import { existsSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, Link, Result } from "../../../packages/fap-link/link.ts";
import { foreignLayout, OVIS_LAYOUT_DOC } from "../../../packages/hc/layout-doc.ts";
import { layoutCalls } from "../../../packages/hc/layout-ops.ts";
import { LAYOUT_DOC } from "../../../packages/hc/snapshot.ts";
import { HC_OTHER_WORKSPACE_ID } from "../../../packages/protocol/machines.ts";
import type { SplitPaneDirection } from "../../../packages/protocol/protocol.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import type { PrivatePaneMeta, SocketOwner } from "../core/index.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import { HerdrError, paneClose, paneSplit, sessionSnapshot, tabCreate, workspaceCreate } from "../herdr/client.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { badRequest, conflictResponse, jsonResponse } from "../platform/http.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { type Access, ownerAccess } from "../services/access/access.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { buildTerminalHandoff, type HandoffMode, type HandoffOptions, type HandoffPlan, type HandoffThreadInfo, validateTrustedLocalEndpoint } from "../services/fap/handoff.ts";
import { FAP_FEATURE_DISABLED_CODE, FAP_FEATURE_DISABLED_MESSAGE, FAP_SOCKET_PATH } from "../services/fap/ops.ts";
import { createSession, type SessionMode } from "../services/fap/session.ts";
import { extractCanonicalThreadId, type ThreadHub, type ThreadReadScope } from "../services/fap/thread-hub.ts";

export { FAP_FEATURE_DISABLED_CODE, FAP_FEATURE_DISABLED_MESSAGE, FAP_SOCKET_PATH };

export const FAP_HANDOFF_TERMINAL_PATH = "/api/fap/handoff-terminal";
export const FAP_RELEASE_HANDOFF_PATH = "/api/fap/release-handoff";

/** The most agent-link sockets one host holds; one more is answered 503 busy. */
export const MAX_SESSIONS = 32;
let open = 0;

const VALID_HANDOFF_MODES: ReadonlySet<string> = new Set<HandoffMode>(["auto", "co-attach", "fork", "takeover"]);
const VALID_PLACEMENTS: ReadonlySet<string> = new Set<HandoffPlacement>(["new-workspace", "new-tab", "split"]);
/** Strict allowlist of explicit terminal/stopped FAP thread states. Missing, empty, or unrecognized states count as NOT stopped. */
const STOPPED_THREAD_STATUSES: ReadonlySet<string> = new Set([
  "idle",
  "stopped",
  "completed",
  "interrupted",
  "cancelled",
  "failed",
  "error",
]);
const DEFAULT_INTERRUPT_STOP_TIMEOUT_MS = 5_000;

export interface FapSocketOptions {
  /** Active `ThreadHub` when `experimentalFapHandoff` is enabled; omitted when feature is OFF. */
  readonly hub?: Link | undefined;
  /** Bare local `Link` fallback used when `hub` is omitted (defaults to `hostBridge()`). */
  readonly bridge?: Link | undefined;
  readonly fapDisabled?: boolean;
  readonly localFiles?: boolean;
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
  readonly hub?: ThreadHub | undefined;
  readonly fapDisabled?: boolean;
  readonly localFiles?: boolean;
  /** Enables local terminal handoff / release endpoints (defaults to `false`). */
  readonly featureEnabled?: boolean;
  readonly launchTerminal?: HandoffLauncher;
  /** Optional placement preflight hook run BEFORE `thread_interrupt` or launch. */
  readonly verifyPlacement?: (target: { readonly placement: HandoffPlacement; readonly workspaceId?: string; readonly tabId?: string; readonly paneId?: string }) => Promise<void> | void;
  /** Called immediately after a pane is launched so owner-only ACL is active before the next snapshot sweep. */
  readonly onPaneLaunched?: (paneId: string, meta?: PrivatePaneMeta) => void;
  readonly codexHome?: string;
  readonly resolveEndpoints?: (info: HandoffThreadInfo) => HandoffOptions | Promise<HandoffOptions>;
  /** Failure-deadline bound for event-driven stop confirmation after `thread_interrupt` (defaults to 5000 ms). */
  readonly interruptStopTimeoutMs?: number;
}

/**
 * Who may reach this PC's local agent link:
 * - Unauthenticated (`level === "none"`): refused `401 unauthorized`.
 * - Open LAN or Portal visitors (`via === "open" | "portal"`): refused `403 owner_only` even with drive.
 * - Owner (`ownerAccess(access)`): allowed (`operate` by default, or `read` with `?mode=read`).
 * - Paired watch device (`access.role === "watch"`, neither open nor Portal): allowed in strict `read` mode.
 */
export function fapRefusal(access: Access): { status: 401 | 403; code: "unauthorized" | "owner_only"; message: string } | null {
  if (access.level === "none") return { status: 401, code: "unauthorized", message: "pair this device, or use the token" };
  if (access.via === "open" || access.via === "portal") {
    return { status: 403, code: "owner_only", message: "Only this PC's owner can use its agent link" };
  }
  if (ownerAccess(access)) return null;
  if (access.role === "watch") return null;
  return { status: 403, code: "owner_only", message: "Only this PC's owner can use its agent link" };
}

/** Resolves the `/ws/fap` session mode for an authorized caller, or null if refused. */
export function fapSessionMode(access: Access, url?: URL): SessionMode | null {
  if (fapRefusal(access) !== null) return null;
  if (ownerAccess(access)) return url?.searchParams.get("mode") === "read" ? "read" : "operate";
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
 * Upgrades `/ws/fap` strictly to a LOCAL agent-link session (refusing any remote `?machine_id != local` with
 * `400 unsupported`), or answers why not. When `experimentalFapHandoff` is OFF (`options.hub === undefined`),
 * attaches directly to `options.bridge ?? hostBridge()` with zero `ThreadHub` or lock-file I/O.
 */
export function handleFapSocket(
  request: Request,
  access: Access,
  upgrade: (owner: SocketOwner, readOnly?: boolean) => boolean,
  bridgeOrOptions?: Link | FapSocketOptions,
): Response | undefined {
  if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
  const options: FapSocketOptions = isLink(bridgeOrOptions) ? { bridge: bridgeOrOptions } : (bridgeOrOptions ?? {});
  const refusal = fapRefusal(access);
  if (refusal !== null) return jsonResponse({ error: { code: refusal.code, message: refusal.message } }, refusal.status);
  if (options.fapDisabled === true || options.localFiles === false) {
    return jsonResponse({ error: { code: "unsupported", message: "This machine is an hc-only proxy and does not expose a FAP agent link" } }, 400);
  }
  const url = new URL(request.url);
  const machineId = url.searchParams.get("machine_id");
  if (machineId !== null && machineId !== "local") {
    return jsonResponse({ error: { code: "unsupported", message: "The agent link is this PC's own" } }, 400);
  }
  const mode = fapSessionMode(access, url) ?? "read";
  if (open >= MAX_SESSIONS) return jsonResponse({ error: { code: "busy", message: "Too many agent link sockets are open" } }, 503);
  const link = options.hub ?? options.bridge ?? hostBridge();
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

function extractStatusFromRead(result: JsonObject): string | undefined {
  const nested = isRecord(result["thread"]) ? result["thread"] : undefined;
  const fromNested = nested === undefined ? undefined : nonEmptyString(nested["status"]);
  return fromNested ?? nonEmptyString(result["status"]);
}

function isStoppedStatus(status: string | undefined): boolean {
  return status !== undefined && STOPPED_THREAD_STATUSES.has(status.trim().toLowerCase());
}

function extractCallerScope(raw: Record<string, unknown>): ThreadReadScope {
  const cwd = nonEmptyString(raw["cwd"]);
  const harness = nonEmptyString(raw["harness"]);
  const allScope = typeof raw["all_scope"] === "boolean" ? raw["all_scope"] : undefined;
  return {
    ...(cwd === undefined ? {} : { cwd }),
    ...(harness === undefined ? {} : { harness }),
    ...(allScope === undefined ? {} : { all_scope: allScope }),
  };
}

function extractThreadMetadata(
  canonicalThreadId: string,
  result: JsonObject,
  trustedDirs?: readonly string[],
): { info: HandoffThreadInfo; endpoints: Omit<HandoffOptions, "mode" | "env" | "trustedDirs"> } {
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

  // Strictly validate any endpoint metadata against local trusted socket/loopback rules before ever accepting it.
  const socketUrl = validateTrustedLocalEndpoint("socketUrl", pick("socket_url", "socketUrl"), trustedDirs);
  const rpcSocket = validateTrustedLocalEndpoint("rpcSocket", pick("rpc_socket", "rpcSocket"), trustedDirs);
  const serverUrl = validateTrustedLocalEndpoint("serverUrl", pick("server_url", "serverUrl"), trustedDirs);

  const info: HandoffThreadInfo = {
    thread: canonicalThreadId,
    harness,
    ...(surface === undefined ? {} : { surface }),
    ...(sessionId === undefined ? {} : { session_id: sessionId }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(model === undefined ? {} : { model }),
    ...(status === undefined ? {} : { status }),
  };

  const endpoints: Omit<HandoffOptions, "mode" | "env" | "trustedDirs"> = {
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
    const pane = snap.panes.find((candidate) => candidate.pane_id === pId);
    if (!pane) {
      throw new HerdrError("pane_not_found", `pane ${pId} not found`);
    }
    // Check split eligibility BEFORE interrupting any active thread (mirrors LayoutStore.split preconditions).
    if (pane.own_tab === true || pane.workspace_id === HC_OTHER_WORKSPACE_ID) {
      throw new HerdrError("unsupported", `pane ${pId} is in a tab of its own terminal: it does not split`);
    }
    if (capabilities().attach === "hc") {
      const hc = coreConnection();
      const hello = await hc.hello();
      if (!layoutCalls(hello)) {
        throw new HerdrError("unsupported", "this herdr-core keeps no documents Ovis can write");
      }
      const appDoc = await hc.call("doc.get", { name: LAYOUT_DOC });
      if (appDoc.value !== null && appDoc.value !== undefined) {
        throw new HerdrError("unsupported", "the Herdr app arranges this core's workspaces, tabs and panes");
      }
      const ovisDoc = await hc.call("doc.get", { name: OVIS_LAYOUT_DOC });
      if (foreignLayout(ovisDoc.value)) {
        throw new HerdrError("unsupported", "a newer Ovis keeps this core's layout");
      }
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

/**
 * Confirms via fresh `thread_read` and (if still stopping asynchronously) an event-driven wait on `hub`
 * that an interrupted thread has actually reached an explicit stopped state (zero fixed sleeps / zero polling).
 * Missing, empty, or unrecognized status counts as NOT stopped.
 */
async function confirmThreadStopped(hub: ThreadHub, canonicalId: string, scope: ThreadReadScope, timeoutMs: number): Promise<boolean> {
  const checkRead = async (): Promise<boolean> => {
    const readParams: JsonObject = {
      thread: canonicalId,
      ...(scope.cwd === undefined ? {} : { cwd: scope.cwd }),
      ...(scope.harness === undefined ? {} : { harness: scope.harness }),
      ...(scope.all_scope === undefined ? {} : { all_scope: scope.all_scope }),
    };
    const fresh = await hub.call("thread_read", readParams);
    if (fresh.kind === "error") return false;
    return isStoppedStatus(extractStatusFromRead(fresh)) && hub.threadActivity(canonicalId)?.active !== true;
  };

  if (await checkRead()) return true;

  // Event-driven wait: subscribe until `turn_ended` or `idle` arrives, bounded by a failure-deadline timer.
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubNotice: (() => void) | undefined;

  const stoppedEvent = await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      unsubNotice?.();
      stop.abort();
      resolve(value);
    };

    timer = setTimeout(() => finish(false), timeoutMs);
    unsubNotice = hub.onNotice((notice) => {
      if (notice.kind === "turn_ended" && notice.thread === canonicalId && !notice.replayed) {
        finish(true);
      } else if (notice.kind === "active_changed" && !notice.activeThreads.includes(canonicalId)) {
        finish(true);
      }
    });

    void (async () => {
      try {
        for await (const event of hub.subscribe({ thread: canonicalId, until_idle: true, signal: stop.signal })) {
          if (event.kind === "idle" || (event.kind === "turn_ended" && !("v" in event))) {
            finish(true);
            return;
          }
        }
        finish(hub.threadActivity(canonicalId)?.active !== true);
      } catch {
        finish(false);
      }
    })();
  });

  if (!stoppedEvent) return false;
  return checkRead();
}

function ownerMutationRefusal(request: Request, access: Access): Response | null {
  if (request.method !== "POST") return jsonResponse({ error: { code: "method_not_allowed", message: "Use POST" } }, 405);
  if (!sameOrigin(request)) return jsonResponse({ error: { code: "invalid_origin", message: "Use controls from this app" } }, 403);
  if (access.level === "none") return jsonResponse({ error: { code: "unauthorized", message: "pair this device, or use the token" } }, 401);
  if (!ownerAccess(access)) return jsonResponse({ error: { code: "owner_only", message: "Only this PC's owner can manage FAP terminal handoffs" } }, 403);
  return null;
}

/**
 * `POST /api/fap/handoff-terminal`: preflights feature flag, runtime, and placement/split eligibility, resolves the
 * canonical immutable thread UUID fresh, atomically reserves ownership (`takeover` or `co-attach`) BEFORE interrupting
 * or launching, verifies interrupt actually stops an active thread, binds the lock to `hc`'s returned pane id (never
 * rolling back a confirmed launch), and marks every launched pane owner-only.
 */
export async function handleFapHandoffTerminal(request: Request, access: Access, options: FapHandoffOptions): Promise<Response> {
  const denied = ownerMutationRefusal(request, access);
  if (denied !== null) return denied;
  if (options.fapDisabled === true || options.localFiles === false) {
    return badRequest("unsupported", "This machine is an hc-only proxy and does not expose a FAP agent link");
  }
  if (options.featureEnabled !== true) return featureDisabledResponse();

  const hub = options.hub;
  if (hub === undefined) return featureDisabledResponse();
  if (hub.isLockStoreCorrupt()) {
    return jsonResponse({ error: { code: "lock_store_corrupt", message: "FAP handoff lock store is corrupt; handoffs are refused" } }, 503);
  }
  if (!hub.isBaselineReady()) {
    return jsonResponse({ error: { code: "baseline_not_ready", message: "FAP handoff lock baseline is not ready yet" } }, 503);
  }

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

  // Preflight placement and split eligibility BEFORE interrupting or launching anything.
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
    if (error instanceof HerdrError && error.code === "unsupported") {
      return jsonResponse({ error: { code: error.code, message: error.message } }, 400);
    }
    return errorResponse(error);
  }

  const callerScope = extractCallerScope(raw);
  const read = await hub.call("thread_read", {
    thread: submittedThread,
    ...(callerScope.cwd === undefined ? {} : { cwd: callerScope.cwd }),
    ...(callerScope.harness === undefined ? {} : { harness: callerScope.harness }),
    ...(callerScope.all_scope === undefined ? {} : { all_scope: callerScope.all_scope }),
  });
  if (read.kind === "error") {
    return jsonResponse({ error: { code: read.error.code, message: read.error.message } }, fapErrorStatus(read.error.code));
  }

  const canonicalId = extractCanonicalThreadId(read);
  if (canonicalId === undefined) {
    return jsonResponse(
      { error: { code: "invalid_response", message: "thread_read did not return an authoritative canonical thread id" } },
      502,
    );
  }
  const trustedDirs = options.codexHome !== undefined ? [options.codexHome] : undefined;
  const { info, endpoints } = extractThreadMetadata(canonicalId, read, trustedDirs);
  const extraEndpoints = options.resolveEndpoints === undefined ? {} : await options.resolveEndpoints(info);
  const detectedCodexSocket =
    info.harness === "codex" && info.surface === "app-server" && endpoints.socketUrl === undefined && extraEndpoints.socketUrl === undefined
      ? resolveCodexAppServerSocket(options.codexHome)
      : undefined;

  const handoffOptions: HandoffOptions = {
    ...endpoints,
    ...extraEndpoints,
    ...(detectedCodexSocket === undefined ? {} : { socketUrl: detectedCodexSocket }),
    ...(trustedDirs === undefined ? {} : { trustedDirs }),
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

  // Both `takeover` AND `co-attach` reserve ownership so a takeover can never start a second live writer during co-attach.
  let reservationGeneration: number | undefined;
  if (plan.mode === "takeover" || plan.mode === "co-attach") {
    const reserved = hub.reserveHandoff(canonicalId, plan.mode);
    if (!reserved.ok) {
      if (reserved.reason === "lock_store_corrupt") {
        return jsonResponse({ error: { code: "lock_store_corrupt", message: "FAP handoff lock store is corrupt; handoffs are refused" } }, 503);
      }
      if (reserved.reason === "baseline_not_ready") {
        return jsonResponse({ error: { code: "baseline_not_ready", message: "FAP handoff lock baseline is not ready yet" } }, 503);
      }
      if (reserved.reason === "core_identity_unavailable") {
        return jsonResponse({ error: { code: "core_identity_unavailable", message: "herdr core identity is unavailable; handoffs are refused" } }, 503);
      }
      const msg = reserved.paneId !== undefined
        ? `Thread ${canonicalId} is already handed off to terminal pane ${reserved.paneId}`
        : `Thread ${canonicalId} already has a terminal handoff in progress`;
      return conflictResponse("writes_held", msg);
    }
    reservationGeneration = reserved.generation;

    if (plan.mode === "takeover") {
      // Strict allowlist: missing, empty, or unrecognized status counts as NOT stopped and requires confirmed stop.
      const confirmedStopped = hub.threadActivity(canonicalId)?.active !== true && isStoppedStatus(info.status);
      if (!confirmedStopped) {
        let interrupted: Result;
        try {
          interrupted = await hub.interruptReservedTakeover(canonicalId, reservationGeneration);
        } catch (error) {
          hub.cancelHandoffReservation(canonicalId, reservationGeneration);
          const message = error instanceof Error && error.message !== "" ? error.message : "Failed to interrupt active thread before takeover";
          return jsonResponse({ error: { code: "interrupt_failed", message } }, 502);
        }
        if (interrupted.kind === "error") {
          hub.cancelHandoffReservation(canonicalId, reservationGeneration);
          return jsonResponse(
            { error: { code: interrupted.error.code, message: interrupted.error.message } },
            fapErrorStatus(interrupted.error.code),
          );
        }
        const stopTimeoutMs = options.interruptStopTimeoutMs ?? DEFAULT_INTERRUPT_STOP_TIMEOUT_MS;
        const stopped = await confirmThreadStopped(hub, canonicalId, callerScope, stopTimeoutMs);
        if (!stopped) {
          hub.cancelHandoffReservation(canonicalId, reservationGeneration);
          return jsonResponse(
            { error: { code: "interrupt_not_stopped", message: "Thread did not reach a stopped state after interrupt; takeover aborted." } },
            504,
          );
        }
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
    const postLaunchPane = extractLaunchedPaneId(error);
    if (postLaunchPane !== undefined) {
      options.onPaneLaunched?.(postLaunchPane, { cwd: plan.cwd });
      if (reservationGeneration !== undefined) {
        try {
          hub.bindHandoffPane(canonicalId, reservationGeneration, postLaunchPane);
        } catch {
          // Keep reservation/lock fail-closed in memory; do not cancel after confirmed launch.
        }
      }
    } else if (reservationGeneration !== undefined && !isPostLaunchError(error)) {
      hub.cancelHandoffReservation(canonicalId, reservationGeneration);
    }
    return errorResponse(error);
  }

  options.onPaneLaunched?.(launched.paneId, { cwd: plan.cwd, tabId: launched.tabId, workspaceId: launched.workspaceId });
  if (reservationGeneration !== undefined) {
    let bound = false;
    try {
      bound = hub.bindHandoffPane(canonicalId, reservationGeneration, launched.paneId);
    } catch {
      bound = false;
    }
    if (!bound) {
      // Pane is already live and marked owner-only; keep lock/reservation active fail-closed and return explicit error.
      return jsonResponse(
        {
          error: {
            code: "handoff_bind_failed",
            message: `Terminal pane ${launched.paneId} was launched, but binding/persisting the handoff lock failed; writes remain locked.`,
            paneId: launched.paneId,
            thread: canonicalId,
          },
        },
        500,
      );
    }
  }

  // Never echo endpoint URLs or raw command argv in the HTTP response.
  return jsonResponse({
    ok: true,
    thread: canonicalId,
    workspaceId: launched.workspaceId,
    tabId: launched.tabId,
    paneId: launched.paneId,
    mode: plan.mode,
    requiresLock: plan.requiresLock,
    ...(plan.warning === undefined ? {} : { warning: plan.warning }),
  });
}

export interface FapReleaseOptions {
  readonly fapDisabled?: boolean;
  readonly localFiles?: boolean;
  readonly featureEnabled?: boolean;
  /** Checks live `hc` state: returns `true` if `paneId` is still alive, `false` if confirmed exited/absent; throws on hc failure. */
  readonly checkPaneLive?: (paneId: string) => Promise<boolean>;
  /** Closes `paneId` via live `hc` when caller explicitly requests `closePane: true`. */
  readonly closePane?: (paneId: string) => Promise<void>;
}

async function defaultCheckPaneLive(paneId: string): Promise<boolean> {
  const snap = await sessionSnapshot();
  return snap.panes.some((pane) => pane.pane_id === paneId);
}

/**
 * `POST /api/fap/release-handoff`: unlocks a FAP thread handoff lock ONLY when:
 * 1. BOTH non-empty `thread` (or `threadId`) AND non-empty `paneId` match the active lock; AND
 * 2. Live `hc` proves the terminal pane is detached/exited (if still alive, refuses `409 pane_still_active`,
 *    or closes + re-verifies gone when `closePane: true` is passed; fails closed `503` if live `hc` fails).
 */
export async function handleFapReleaseHandoff(
  request: Request,
  access: Access,
  hub: ThreadHub | undefined,
  options?: FapReleaseOptions,
): Promise<Response> {
  const denied = ownerMutationRefusal(request, access);
  if (denied !== null) return denied;
  if (options?.fapDisabled === true || options?.localFiles === false) {
    return badRequest("unsupported", "This machine is an hc-only proxy and does not expose a FAP agent link");
  }
  if (options?.featureEnabled !== true) return featureDisabledResponse();
  if (hub === undefined) return featureDisabledResponse();
  if (hub.isLockStoreCorrupt()) {
    return jsonResponse({ error: { code: "lock_store_corrupt", message: "FAP handoff lock store is corrupt; releases are refused" } }, 503);
  }
  if (!hub.isBaselineReady()) {
    return jsonResponse({ error: { code: "baseline_not_ready", message: "FAP handoff lock baseline is not ready yet" } }, 503);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return badRequest("invalid_json", "The request body is not valid JSON");
  }
  if (!isRecord(raw)) return badRequest("invalid_request", "Expected a JSON object body");

  const threadFromThread = nonEmptyString(raw["thread"]);
  const threadFromThreadId = nonEmptyString(raw["threadId"]);
  if (raw["thread"] !== undefined && threadFromThread === undefined) {
    return badRequest("invalid_request", "thread must be a non-empty string");
  }
  if (raw["threadId"] !== undefined && threadFromThreadId === undefined) {
    return badRequest("invalid_request", "threadId must be a non-empty string");
  }
  if (threadFromThread !== undefined && threadFromThreadId !== undefined && threadFromThread !== threadFromThreadId) {
    return badRequest("invalid_request", "thread and threadId must match when both are provided");
  }
  const submittedThread = threadFromThread ?? threadFromThreadId;

  const paneFromPaneId = nonEmptyString(raw["paneId"]);
  const paneFromSnake = nonEmptyString(raw["pane_id"]);
  if (raw["paneId"] !== undefined && paneFromPaneId === undefined) {
    return badRequest("invalid_request", "paneId must be a non-empty string");
  }
  if (raw["pane_id"] !== undefined && paneFromSnake === undefined) {
    return badRequest("invalid_request", "pane_id must be a non-empty string");
  }
  if (paneFromPaneId !== undefined && paneFromSnake !== undefined && paneFromPaneId !== paneFromSnake) {
    return badRequest("invalid_request", "paneId and pane_id must match when both are provided");
  }
  const paneId = paneFromPaneId ?? paneFromSnake;

  const closePaneRaw = raw["closePane"];
  if (closePaneRaw !== undefined && typeof closePaneRaw !== "boolean") {
    return badRequest("invalid_request", "closePane must be a boolean");
  }
  const closePaneRequested = closePaneRaw === true;

  // Require BOTH threadId and paneId — reject thread-only or pane-only payloads.
  if (submittedThread === undefined || paneId === undefined) {
    return badRequest("invalid_request", "Both threadId (or thread) and paneId are required to release a handoff lock");
  }

  const callerScope = extractCallerScope(raw);
  const resolved = await hub.resolveCanonicalThreadId(submittedThread, callerScope);
  if (resolved.error !== undefined || resolved.id === undefined) {
    const code = resolved.error?.code ?? "invalid_response";
    const message = resolved.error?.message ?? "thread_read did not return an authoritative canonical thread id";
    return jsonResponse({ error: { code, message } }, fapErrorStatus(code));
  }
  const canonicalThread = resolved.id;

  // Verify the lock matches (canonicalThread, paneId) BEFORE checking/closing any live hc pane.
  const match = hub.checkMatchingLock(canonicalThread, paneId);
  if (match === "lock_store_corrupt") {
    return jsonResponse({ error: { code: "lock_store_corrupt", message: "FAP handoff lock store is corrupt" } }, 503);
  }
  if (match === "baseline_not_ready") {
    return jsonResponse({ error: { code: "baseline_not_ready", message: "FAP handoff lock baseline is not ready yet" } }, 503);
  }
  if (match === "core_identity_unavailable") {
    return jsonResponse({ error: { code: "core_identity_unavailable", message: "herdr core identity is unavailable" } }, 503);
  }
  if (match === "mismatch") {
    return conflictResponse("conflict", `Handoff lock for thread ${canonicalThread} does not match pane ${paneId}`);
  }
  if (match === "not_found") {
    return jsonResponse({ ok: true, released: false });
  }

  // Prove the terminal pane is actually detached/absent via live hc BEFORE dropping ownership.
  const checkPaneLive = options?.checkPaneLive ?? defaultCheckPaneLive;
  const closePaneFn = options?.closePane ?? ((id: string) => paneClose(id).then(() => undefined));
  let isLive: boolean;
  try {
    isLive = await checkPaneLive(paneId);
  } catch {
    return jsonResponse(
      { error: { code: "detach_verification_failed", message: `Could not verify detach of terminal pane ${paneId} via herdr-core; handoff lock kept.` } },
      503,
    );
  }
  if (isLive) {
    if (!closePaneRequested) {
      return conflictResponse(
        "pane_still_active",
        `Terminal pane ${paneId} is still active; close the pane or pass closePane: true to release handoff ownership.`,
      );
    }
    try {
      await closePaneFn(paneId);
    } catch (error) {
      return errorResponse(error);
    }
    try {
      isLive = await checkPaneLive(paneId);
    } catch {
      return jsonResponse(
        { error: { code: "detach_verification_failed", message: `Could not verify pane ${paneId} closed via herdr-core; handoff lock kept.` } },
        503,
      );
    }
    if (isLive) {
      return conflictResponse(
        "pane_still_active",
        `Terminal pane ${paneId} is still active after close request; handoff lock kept.`,
      );
    }
  }

  const outcome = hub.unlockMatching(canonicalThread, paneId);
  if (outcome === "lock_store_corrupt") {
    return jsonResponse({ error: { code: "lock_store_corrupt", message: "FAP handoff lock store is corrupt" } }, 503);
  }
  if (outcome === "baseline_not_ready") {
    return jsonResponse({ error: { code: "baseline_not_ready", message: "FAP handoff lock baseline is not ready yet" } }, 503);
  }
  if (outcome === "core_identity_unavailable") {
    return jsonResponse({ error: { code: "core_identity_unavailable", message: "herdr core identity is unavailable" } }, 503);
  }
  if (outcome === "persist_failed") {
    return jsonResponse({ error: { code: "persist_failed", message: "Failed to persist handoff release state" } }, 500);
  }
  if (outcome === "mismatch") {
    return conflictResponse("conflict", `Handoff lock for thread ${canonicalThread} does not match pane ${paneId}`);
  }
  return jsonResponse({ ok: true, released: outcome === "released" });
}
