import { existsSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, Link, Result } from "../../../packages/fap-link/link.ts";
import { HC_OTHER_WORKSPACE_ID } from "../../../packages/protocol/machines.ts";
import type { SplitPaneDirection } from "../../../packages/protocol/protocol.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import type { SocketOwner } from "../core/index.ts";
import { HerdrError, paneSplit, sessionSnapshot, tabCreate, workspaceCreate } from "../herdr/client.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { badRequest, conflictResponse, jsonResponse } from "../platform/http.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { type Access, ownerAccess } from "../services/access/access.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { createFapRelay, FAP_FEATURE_DISABLED_CODE, FAP_FEATURE_DISABLED_MESSAGE, FapRelayError, type FapRelayMachineKind, type FapRelayOptions, resolveFapRelayTarget, resolveRemoteFapCredential } from "../services/fap/fap-relay.ts";
import { buildTerminalHandoff, type HandoffMode, type HandoffOptions, type HandoffPlan, type HandoffThreadInfo } from "../services/fap/handoff.ts";
import { FAP_SOCKET_PATH } from "../services/fap/ops.ts";
import { createSession, type SessionMode } from "../services/fap/session.ts";
import { createThreadHub, extractCanonicalThreadId, type ThreadHub } from "../services/fap/thread-hub.ts";
import { windowPcOnly } from "./machine-api.ts";

export { FAP_FEATURE_DISABLED_CODE, FAP_FEATURE_DISABLED_MESSAGE, FAP_SOCKET_PATH, resolveRemoteFapCredential };

export const FAP_HANDOFF_TERMINAL_PATH = "/api/fap/handoff-terminal";
export const FAP_RELEASE_HANDOFF_PATH = "/api/fap/release-handoff";

/** The most agent-link sockets one host holds; one more is answered 503 busy. */
export const MAX_SESSIONS = 32;
let open = 0;

let fallbackHub: ThreadHub | undefined;
function defaultHub(): ThreadHub {
  fallbackHub ??= createThreadHub(hostBridge());
  return fallbackHub;
}

const VALID_HANDOFF_MODES: ReadonlySet<string> = new Set<HandoffMode>(["auto", "co-attach", "fork", "takeover"]);
const VALID_PLACEMENTS: ReadonlySet<string> = new Set<HandoffPlacement>(["new-workspace", "new-tab", "split"]);
const ACTIVE_THREAD_STATUSES: ReadonlySet<string> = new Set(["running", "working", "active", "blocked"]);

export interface FapMachineLookup {
  endpoint(id: string): { url: string; token: string } | undefined;
  ownWindowDrives(id: string): boolean;
  trackTerminal(id: string, close: () => void): () => void;
  list(): readonly { id: string; kind?: FapRelayMachineKind; fapUnsupported?: boolean; localFiles?: boolean }[];
}

export interface FapSocketOptions {
  readonly hub?: Link;
  readonly bridge?: Link;
  readonly machines?: FapMachineLookup | null;
  readonly windowCredential?: boolean;
  readonly bridgeAuthorized?: boolean;
  readonly fapDisabled?: boolean;
  readonly localFiles?: boolean;
  /** Enables remote `?machine_id != local` FAP relay (defaults to `false`). */
  readonly remoteEnabled?: boolean;
  readonly relayOptions?: Pick<FapRelayOptions, "openSocket" | "connectTimeoutMs">;
}

export type HandoffPlacement = "new-workspace" | "new-tab" | "split";

export interface HandoffLaunchRequest {
  readonly placement: HandoffPlacement;
  readonly workspaceId?: string;
  readonly tabId?: string;
  readonly paneId?: string;
  readonly direction?: SplitPaneDirection;
  readonly plan: HandoffPlan;
}

export interface HandoffLaunchResult {
  readonly workspaceId: string;
  readonly tabId: string;
  readonly paneId: string;
}

export type HandoffLauncher = (request: HandoffLaunchRequest) => Promise<HandoffLaunchResult>;

export interface FapHandoffOptions {
  readonly hub?: ThreadHub;
  readonly bridgeAuthorized?: boolean;
  readonly fapDisabled?: boolean;
  readonly localFiles?: boolean;
  /** Enables terminal handoff / release endpoints (defaults to `false`). */
  readonly featureEnabled?: boolean;
  readonly launchTerminal?: HandoffLauncher;
  /** Optional placement preflight hook run BEFORE `thread_interrupt` or launch. */
  readonly verifyPlacement?: (target: { readonly placement: HandoffPlacement; readonly workspaceId?: string; readonly tabId?: string; readonly paneId?: string }) => Promise<void> | void;
  /** Called immediately after a pane is launched so owner-only ACL is active before the next snapshot sweep. */
  readonly onPaneLaunched?: (paneId: string) => void;
  readonly codexHome?: string;
  readonly resolveEndpoints?: (info: HandoffThreadInfo) => HandoffOptions | Promise<HandoffOptions>;
}

/**
 * Who may reach this PC's agent link:
 * - Authenticated SSH/bridge peer (`bridgeAuthorized`): allowed (`operate` by default, or `read` with `?mode=read`).
 * - Unauthenticated (`level === "none"`): refused `401 unauthorized`.
 * - Open LAN or Portal visitors (`via === "open" | "portal"`): refused `403 owner_only` even with drive.
 * - Owner (`ownerAccess(access)`): allowed (`operate` by default, or `read` with `?mode=read`).
 * - Paired watch device (`access.role === "watch"`, neither open nor Portal): allowed in strict `read` mode.
 */
export function fapRefusal(access: Access, bridgeAuthorized = false): { status: 401 | 403; code: "unauthorized" | "owner_only"; message: string } | null {
  if (bridgeAuthorized) return null;
  if (access.level === "none") return { status: 401, code: "unauthorized", message: "pair this device, or use the token" };
  if (access.via === "open" || access.via === "portal") {
    return { status: 403, code: "owner_only", message: "Only this PC's owner can use its agent link" };
  }
  if (ownerAccess(access)) return null;
  if (access.role === "watch") return null;
  return { status: 403, code: "owner_only", message: "Only this PC's owner can use its agent link" };
}

/** Resolves the `/ws/fap` session mode for an authorized caller, or null if refused. */
export function fapSessionMode(access: Access, url?: URL, bridgeAuthorized = false): SessionMode | null {
  if (fapRefusal(access, bridgeAuthorized) !== null) return null;
  if (bridgeAuthorized || ownerAccess(access)) return url?.searchParams.get("mode") === "read" ? "read" : "operate";
  return "read";
}

function isLink(value: Link | FapSocketOptions | undefined): value is Link {
  return value !== undefined && "call" in value && typeof value.call === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function featureDisabledResponse(): Response {
  return jsonResponse({ error: { code: FAP_FEATURE_DISABLED_CODE, message: FAP_FEATURE_DISABLED_MESSAGE } }, 403);
}

/**
 * Upgrades `/ws/fap` to a local `ThreadHub`-backed agent-link session or a remote `FapRelay` when
 * `?machine_id=<id>` targets another PC (gated by `remoteEnabled`, OFF by default), or answers why not.
 */
export function handleFapSocket(
  request: Request,
  access: Access,
  upgrade: (owner: SocketOwner, readOnly?: boolean) => boolean,
  bridgeOrOptions?: Link | FapSocketOptions,
): Response | undefined | Promise<Response | undefined> {
  if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
  const options: FapSocketOptions = isLink(bridgeOrOptions) ? { hub: bridgeOrOptions } : (bridgeOrOptions ?? {});
  const bridgeAuthorized = options.bridgeAuthorized === true;
  const refusal = fapRefusal(access, bridgeAuthorized);
  if (refusal !== null) return jsonResponse({ error: { code: refusal.code, message: refusal.message } }, refusal.status);
  if (options.fapDisabled === true || options.localFiles === false) {
    return jsonResponse({ error: { code: "unsupported", message: "This machine is an hc-only proxy and does not expose a FAP agent link" } }, 400);
  }
  const url = new URL(request.url);
  const mode = fapSessionMode(access, url, bridgeAuthorized) ?? "read";
  const machineId = url.searchParams.get("machine_id");

  if (machineId !== null && machineId !== "local") {
    if (options.remoteEnabled !== true) return featureDisabledResponse();
    if (access.level === "none") return jsonResponse({ error: { code: "unauthorized", message: "pair this device, or use the token" } }, 401);
    const machines = options.machines;
    if (machines === null || machines === undefined) {
      return jsonResponse({ error: { code: "unsupported", message: "The agent link is this PC's own" } }, 400);
    }
    if (options.windowCredential !== true && machines.ownWindowDrives(machineId)) return windowPcOnly();

    const resolved = resolveFapRelayTarget(machines, machineId);
    if (resolved.refusal !== null) {
      return jsonResponse({ error: { code: resolved.refusal.code, message: resolved.refusal.message } }, resolved.refusal.status);
    }
    const { target } = resolved;
    const credential = resolveRemoteFapCredential(request, access, target.token);
    if (!credential.ok) {
      return jsonResponse({ error: { code: credential.code, message: credential.message } }, credential.status);
    }
    if (open >= MAX_SESSIONS) return jsonResponse({ error: { code: "busy", message: "Too many agent link sockets are open" } }, 503);

    open += 1;
    let counted = true;
    const release = () => {
      if (counted) {
        counted = false;
        open -= 1;
      }
    };

    let relay: ReturnType<typeof createFapRelay>;
    try {
      relay = createFapRelay(
        { ...target, token: credential.token, authScheme: credential.authScheme },
        {
          readOnly: mode === "read",
          trackDisconnect: (onDisconnect) => machines.trackTerminal(machineId, onDisconnect),
          ...options.relayOptions,
        },
      );
    } catch (error) {
      release();
      if (error instanceof FapRelayError) {
        return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      }
      return jsonResponse({ error: { code: "unavailable", message: error instanceof Error ? error.message : "Remote agent link unavailable" } }, 502);
    }

    const owner: SocketOwner = {
      bind: (client) => relay.bind(client),
      message: (raw) => relay.message(raw),
      close(code?: number, reason?: string) {
        release();
        relay.close(code, reason);
      },
    };

    return (async (): Promise<Response | undefined> => {
      try {
        await relay.ready;
      } catch (error) {
        owner.close();
        if (error instanceof FapRelayError) {
          return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
        }
        return jsonResponse({ error: { code: "unavailable", message: "Remote agent link unavailable" } }, 502);
      }
      if (upgrade(owner, mode === "read")) return undefined;
      owner.close();
      return new Response("websocket upgrade required", { status: 426 });
    })();
  }

  if (open >= MAX_SESSIONS) return jsonResponse({ error: { code: "busy", message: "Too many agent link sockets are open" } }, 503);
  const link = options.hub ?? options.bridge ?? defaultHub();
  const session = createSession(link, { mode });
  open += 1;
  let counted = true;
  const owner: SocketOwner = {
    bind: (client) => session.bind(client),
    message: (raw) => session.message(raw),
    close(code?: number, reason?: string) {
      if (counted) {
        counted = false;
        open -= 1;
      }
      session.close(code, reason);
    },
  };
  if (upgrade(owner, mode === "read")) return undefined;
  owner.close();
  return new Response("websocket upgrade required", { status: 426 });
}

function resolveCodexAppServerSocket(codexHome?: string): string | undefined {
  const home = codexHome ?? process.env["CODEX_HOME"] ?? join(userHome(), ".codex");
  const candidates = [
    join(home, "app-server", "app-server.sock"),
    join(home, "app-server.sock"),
    join(home, "app-server-control", "app-server-control.sock"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return `unix://${candidate}`;
  }
  return undefined;
}

function extractThreadMetadata(canonicalThreadId: string, result: JsonObject): { info: HandoffThreadInfo; endpoints: Omit<HandoffOptions, "mode" | "env"> } {
  const nested = isRecord(result["thread"]) ? result["thread"] : undefined;
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const fromNested = nested === undefined ? undefined : nonEmptyString(nested[key]);
      if (fromNested !== undefined) return fromNested;
      const fromTop = nonEmptyString(result[key]);
      if (fromTop !== undefined) return fromTop;
    }
    return undefined;
  };

  const harness = pick("harness", "agent") ?? "";
  const surface = pick("surface");
  const sessionId = pick("session_id", "sessionId");
  const cwd = pick("cwd");
  const model = pick("model");
  const status = pick("status");

  const socketUrl = pick("socket_url", "socketUrl");
  const rpcSocket = pick("rpc_socket", "rpcSocket");
  const serverUrl = pick("server_url", "serverUrl");

  const info: HandoffThreadInfo = {
    thread: canonicalThreadId,
    harness,
    ...(surface === undefined ? {} : { surface }),
    ...(sessionId === undefined ? {} : { session_id: sessionId }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(model === undefined ? {} : { model }),
    ...(status === undefined ? {} : { status }),
  };

  const endpoints: Omit<HandoffOptions, "mode" | "env"> = {
    ...(socketUrl === undefined ? {} : { socketUrl }),
    ...(rpcSocket === undefined ? {} : { rpcSocket }),
    ...(serverUrl === undefined ? {} : { serverUrl }),
  };

  return { info, endpoints };
}

function fapErrorStatus(code: string): number {
  switch (code) {
    case "not_found":
    case "thread_not_found":
      return 404;
    case "invalid_arguments":
    case "unsupported":
      return 400;
    case "writes_held":
      return 409;
    case "device_unavailable":
      return 503;
    default:
      return 502;
  }
}

async function defaultVerifyPlacement(target: { readonly placement: HandoffPlacement; readonly workspaceId?: string; readonly paneId?: string }): Promise<void> {
  if (target.placement === "new-workspace") return;
  const snap = await sessionSnapshot();
  if (target.placement === "new-tab") {
    const wsId = target.workspaceId!;
    if (wsId !== HC_OTHER_WORKSPACE_ID && !snap.workspaces.some((workspace) => workspace.workspace_id === wsId)) {
      throw new HerdrError("workspace_not_found", `workspace ${wsId} not found`);
    }
    return;
  }
  if (target.placement === "split") {
    const pId = target.paneId!;
    if (!snap.panes.some((pane) => pane.pane_id === pId)) {
      throw new HerdrError("pane_not_found", `pane ${pId} not found`);
    }
  }
}

async function defaultHandoffLauncher(request: HandoffLaunchRequest): Promise<HandoffLaunchResult> {
  if (capabilities().attach !== "hc") {
    throw new HerdrError("unsupported", "Terminal handoff requires the herdr-core (hc) runtime");
  }
  const { plan } = request;
  switch (request.placement) {
    case "new-workspace": {
      const created = await workspaceCreate({
        cwd: plan.cwd,
        argv: plan.argv,
        ...(plan.env === undefined ? {} : { env: plan.env }),
        labels: plan.labels,
      });
      return {
        workspaceId: created.workspace.workspace_id,
        tabId: created.tab.tab_id,
        paneId: created.root_pane.pane_id,
      };
    }
    case "new-tab": {
      const created = await tabCreate({
        workspaceId: request.workspaceId!,
        cwd: plan.cwd,
        argv: plan.argv,
        ...(plan.env === undefined ? {} : { env: plan.env }),
        labels: plan.labels,
      });
      return {
        workspaceId: created.tab.workspace_id,
        tabId: created.tab.tab_id,
        paneId: created.root_pane.pane_id,
      };
    }
    case "split": {
      const pane = await paneSplit(request.paneId!, request.direction ?? "right", false, undefined, {
        cwd: plan.cwd,
        argv: plan.argv,
        ...(plan.env === undefined ? {} : { env: plan.env }),
        labels: plan.labels,
      });
      return {
        workspaceId: pane.workspace_id,
        tabId: pane.tab_id,
        paneId: pane.pane_id,
      };
    }
  }
}

function extractLaunchedPaneId(error: unknown): string | undefined {
  if (isRecord(error) && typeof error["launchedPaneId"] === "string" && error["launchedPaneId"].trim() !== "") {
    return error["launchedPaneId"].trim();
  }
  if (error instanceof Error) {
    const splitMatch = /^pane (\S+) started\b/.exec(error.message);
    if (splitMatch?.[1]) return splitMatch[1];
    const startMatch = /^hc started (\S+),/.exec(error.message);
    if (startMatch?.[1]) return startMatch[1];
  }
  return undefined;
}

function isPostLaunchError(error: unknown): boolean {
  if (extractLaunchedPaneId(error) !== undefined) return true;
  if (error instanceof HerdrError && error.code === "layout_not_saved") return true;
  return false;
}

function ownerMutationRefusal(request: Request, access: Access, bridgeAuthorized = false): Response | null {
  if (request.method !== "POST") return jsonResponse({ error: { code: "method_not_allowed", message: "Use POST" } }, 405);
  if (!sameOrigin(request)) return jsonResponse({ error: { code: "invalid_origin", message: "Use controls from this app" } }, 403);
  if (bridgeAuthorized) return null;
  if (access.level === "none") return jsonResponse({ error: { code: "unauthorized", message: "pair this device, or use the token" } }, 401);
  if (!ownerAccess(access)) return jsonResponse({ error: { code: "owner_only", message: "Only this PC's owner can manage FAP terminal handoffs" } }, 403);
  return null;
}

/**
 * `POST /api/fap/handoff-terminal`: preflights feature flag, runtime, and placement, resolves the canonical immutable
 * thread UUID, atomically reserves takeover ownership BEFORE interrupting or launching, binds the lock to `hc`'s
 * returned pane id, and marks every launched pane owner-only.
 */
export async function handleFapHandoffTerminal(request: Request, access: Access, options: FapHandoffOptions): Promise<Response> {
  const denied = ownerMutationRefusal(request, access, options.bridgeAuthorized === true);
  if (denied !== null) return denied;
  if (options.fapDisabled === true || options.localFiles === false) {
    return badRequest("unsupported", "This machine is an hc-only proxy and does not expose a FAP agent link");
  }
  if (options.featureEnabled !== true) return featureDisabledResponse();

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return badRequest("invalid_json", "The request body is not valid JSON");
  }
  if (!isRecord(raw)) return badRequest("invalid_body", "Expected a JSON object body");

  const submittedThread = nonEmptyString(raw["thread"]);
  if (submittedThread === undefined) return badRequest("invalid_body", "thread must be a non-empty string");

  const modeRaw = raw["mode"];
  if (modeRaw !== undefined && (typeof modeRaw !== "string" || !VALID_HANDOFF_MODES.has(modeRaw))) {
    return badRequest("invalid_body", "mode must be one of auto, co-attach, fork, or takeover");
  }
  const mode = modeRaw as HandoffMode | undefined;

  const placementRaw = raw["placement"];
  if (placementRaw !== undefined && (typeof placementRaw !== "string" || !VALID_PLACEMENTS.has(placementRaw))) {
    return badRequest("invalid_body", "placement must be one of new-workspace, new-tab, or split");
  }
  const placement: HandoffPlacement = (placementRaw as HandoffPlacement | undefined) ?? "new-workspace";

  const workspaceId = nonEmptyString(raw["workspaceId"]);
  if (raw["workspaceId"] !== undefined && workspaceId === undefined) {
    return badRequest("invalid_body", "workspaceId must be a non-empty string");
  }
  const tabId = nonEmptyString(raw["tabId"]);
  if (raw["tabId"] !== undefined && tabId === undefined) {
    return badRequest("invalid_body", "tabId must be a non-empty string");
  }
  const paneId = nonEmptyString(raw["paneId"]);
  if (raw["paneId"] !== undefined && paneId === undefined) {
    return badRequest("invalid_body", "paneId must be a non-empty string");
  }
  const directionRaw = raw["direction"];
  if (directionRaw !== undefined && directionRaw !== "right" && directionRaw !== "down") {
    return badRequest("invalid_body", "direction must be right or down");
  }
  const direction = directionRaw as SplitPaneDirection | undefined;

  if (placement === "new-tab" && workspaceId === undefined) {
    return badRequest("invalid_body", "workspaceId is required when placement is new-tab");
  }
  if (placement === "split" && paneId === undefined) {
    return badRequest("invalid_body", "paneId is required when placement is split");
  }
  if (options.launchTerminal === undefined && capabilities().attach !== "hc") {
    return badRequest("unsupported", "Terminal handoff requires the herdr-core (hc) runtime");
  }

  // Preflight placement BEFORE interrupting or launching anything.
  try {
    if (options.verifyPlacement !== undefined) {
      await options.verifyPlacement({
        placement,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(tabId === undefined ? {} : { tabId }),
        ...(paneId === undefined ? {} : { paneId }),
      });
    } else if (options.launchTerminal === undefined) {
      await defaultVerifyPlacement({
        placement,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(paneId === undefined ? {} : { paneId }),
      });
    }
  } catch (error) {
    return errorResponse(error);
  }

  const hub = options.hub ?? defaultHub();
  const read = await hub.call("thread_read", { thread: submittedThread });
  if (read.kind === "error") {
    return jsonResponse({ error: { code: read.error.code, message: read.error.message } }, fapErrorStatus(read.error.code));
  }

  const canonicalId = extractCanonicalThreadId(read, submittedThread) ?? submittedThread;
  hub.rememberThreadAlias(submittedThread, canonicalId);

  const { info, endpoints } = extractThreadMetadata(canonicalId, read);
  const extraEndpoints = options.resolveEndpoints === undefined ? {} : await options.resolveEndpoints(info);
  const detectedCodexSocket =
    info.harness === "codex" && info.surface === "app-server" && endpoints.socketUrl === undefined && extraEndpoints.socketUrl === undefined
      ? resolveCodexAppServerSocket(options.codexHome)
      : undefined;

  const handoffOptions: HandoffOptions = {
    ...endpoints,
    ...extraEndpoints,
    ...(detectedCodexSocket === undefined ? {} : { socketUrl: detectedCodexSocket }),
    ...(mode === undefined ? {} : { mode }),
  };

  const built = buildTerminalHandoff(info, handoffOptions);
  if (!built.ok) {
    const { error } = built;
    return jsonResponse({
      error: {
        code: error.code,
        message: error.message,
        ...(error.harness === undefined ? {} : { harness: error.harness }),
        ...(error.mode === undefined ? {} : { mode: error.mode }),
        ...(error.suggestedMode === undefined ? {} : { suggestedMode: error.suggestedMode }),
      },
    }, 400);
  }

  const { plan } = built;

  if (plan.mode === "co-attach") {
    const hold = hub.writeHoldOf(canonicalId);
    if (hold !== undefined) {
      const msg = hold.paneId !== undefined
        ? `Thread ${canonicalId} is already handed off to terminal pane ${hold.paneId}`
        : `Thread ${canonicalId} already has a terminal takeover in progress`;
      return conflictResponse("writes_held", msg);
    }
  }

  let reservationGeneration: number | undefined;
  if (plan.requiresLock) {
    const reserved = hub.reserveTakeover(canonicalId);
    if (!reserved.ok) {
      const msg = reserved.paneId !== undefined
        ? `Thread ${canonicalId} is already handed off to terminal pane ${reserved.paneId}`
        : `Thread ${canonicalId} already has a terminal takeover in progress`;
      return conflictResponse("writes_held", msg);
    }
    reservationGeneration = reserved.generation;

    const isActive = hub.threadActivity(canonicalId)?.active === true || (info.status !== undefined && ACTIVE_THREAD_STATUSES.has(info.status));
    if (isActive) {
      let interrupted: Result;
      try {
        interrupted = await hub.interruptReservedTakeover(canonicalId, reservationGeneration);
      } catch (error) {
        hub.cancelTakeoverReservation(canonicalId, reservationGeneration);
        const message = error instanceof Error && error.message !== "" ? error.message : "Failed to interrupt active thread before takeover";
        return jsonResponse({ error: { code: "interrupt_failed", message } }, 502);
      }
      if (interrupted.kind === "error") {
        hub.cancelTakeoverReservation(canonicalId, reservationGeneration);
        return jsonResponse(
          { error: { code: interrupted.error.code, message: interrupted.error.message } },
          fapErrorStatus(interrupted.error.code),
        );
      }
    }
  }

  const launcher = options.launchTerminal ?? defaultHandoffLauncher;
  let launched: HandoffLaunchResult;
  try {
    launched = await launcher({
      placement,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(tabId === undefined ? {} : { tabId }),
      ...(paneId === undefined ? {} : { paneId }),
      ...(direction === undefined ? {} : { direction }),
      plan,
    });
  } catch (error) {
    if (reservationGeneration !== undefined) {
      const postLaunchPane = extractLaunchedPaneId(error);
      if (postLaunchPane !== undefined) {
        hub.bindTakeoverPane(canonicalId, reservationGeneration, postLaunchPane);
        options.onPaneLaunched?.(postLaunchPane);
      } else if (!isPostLaunchError(error)) {
        hub.cancelTakeoverReservation(canonicalId, reservationGeneration);
      }
    }
    return errorResponse(error);
  }

  options.onPaneLaunched?.(launched.paneId);
  if (reservationGeneration !== undefined) {
    hub.bindTakeoverPane(canonicalId, reservationGeneration, launched.paneId);
  }

  return jsonResponse({
    ok: true,
    thread: canonicalId,
    workspaceId: launched.workspaceId,
    tabId: launched.tabId,
    paneId: launched.paneId,
    mode: plan.mode,
    argv: plan.argv,
    requiresLock: plan.requiresLock,
    ...(plan.warning === undefined ? {} : { warning: plan.warning }),
  });
}

/** `POST /api/fap/release-handoff`: unlocks a FAP thread write-lock by exact thread/pane pair (or thread/pane alone). */
export async function handleFapReleaseHandoff(
  request: Request,
  access: Access,
  hub: ThreadHub | undefined,
  bridgeAuthorized = false,
  options?: { readonly fapDisabled?: boolean; readonly localFiles?: boolean; readonly featureEnabled?: boolean },
): Promise<Response> {
  const denied = ownerMutationRefusal(request, access, bridgeAuthorized);
  if (denied !== null) return denied;
  if (options?.fapDisabled === true || options?.localFiles === false) {
    return badRequest("unsupported", "This machine is an hc-only proxy and does not expose a FAP agent link");
  }
  if (options?.featureEnabled !== true) return featureDisabledResponse();

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return badRequest("invalid_json", "The request body is not valid JSON");
  }
  if (!isRecord(raw)) return badRequest("invalid_body", "Expected a JSON object body");

  const submittedThread = nonEmptyString(raw["thread"]);
  if (raw["thread"] !== undefined && submittedThread === undefined) {
    return badRequest("invalid_body", "thread must be a non-empty string");
  }
  const paneId = nonEmptyString(raw["paneId"]);
  if (raw["paneId"] !== undefined && paneId === undefined) {
    return badRequest("invalid_body", "paneId must be a non-empty string");
  }

  const activeHub = hub ?? defaultHub();
  let canonicalThread = submittedThread;
  if (submittedThread !== undefined) {
    const resolved = await activeHub.resolveCanonicalThreadId(submittedThread).catch(() => ({ id: submittedThread }));
    canonicalThread = resolved.id;
  }

  if (paneId === undefined) {
    if (canonicalThread === undefined) {
      return badRequest("invalid_body", "Specify thread or paneId to release a handoff lock");
    }
    return jsonResponse({ ok: true, released: activeHub.unlockThread(canonicalThread) });
  }
  if (canonicalThread !== undefined) {
    const outcome = activeHub.unlockMatching(canonicalThread, paneId);
    if (outcome === "mismatch") {
      return conflictResponse("conflict", `Handoff lock for thread ${canonicalThread} does not match pane ${paneId}`);
    }
    return jsonResponse({ ok: true, released: outcome === "released" });
  }
  return jsonResponse({ ok: true, released: activeHub.unlockByPane(paneId, { explicit: true }).length > 0 });
}
