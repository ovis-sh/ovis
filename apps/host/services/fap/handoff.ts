import { tmpdir } from "node:os";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { FAP_HANDOFF_MODE_LABEL, FAP_OWNER_ONLY_LABEL, FAP_THREAD_LABEL } from "../../../../packages/hc/snapshot.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";

export { FAP_HANDOFF_MODE_LABEL, FAP_OWNER_ONLY_LABEL, FAP_THREAD_LABEL };
export const FAP_HARNESS_LABEL = "ovis.fap_harness";

export type HandoffMode = "auto" | "co-attach" | "fork" | "takeover";
export type ResolvedHandoffMode = "co-attach" | "fork" | "takeover";

export interface HandoffThreadInfo {
  readonly thread: string;
  readonly harness: string;
  readonly surface?: string;
  readonly session_id?: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly status?: string;
}

export interface HandoffOptions {
  readonly mode?: HandoffMode;
  /** Shared Codex app-server local socket URL/path (active when `surface === "app-server"`). */
  readonly socketUrl?: string;
  /** Shared omo local RPC socket path for `--attach`. */
  readonly rpcSocket?: string;
  /** Shared opencode local loopback server URL for `--server`. */
  readonly serverUrl?: string;
  /** Additional trusted local runtime root directories for socket path validation (e.g. test temp/codexHome dirs). */
  readonly trustedDirs?: readonly string[];
  /** Optional extra environment variables passed to the spawned terminal pane. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface HandoffPlan {
  readonly mode: ResolvedHandoffMode;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
  readonly requiresLock: boolean;
  readonly warning?: string;
}

export type HandoffErrorCode =
  | "missing_thread"
  | "missing_session_id"
  | "missing_cwd"
  | "unsupported_harness"
  | "unsupported_mode"
  | "missing_shared_endpoint"
  | "invalid_shared_endpoint";

export interface HandoffError {
  readonly code: HandoffErrorCode;
  readonly message: string;
  readonly harness?: string;
  readonly mode?: HandoffMode;
  readonly suggestedMode?: ResolvedHandoffMode;
}

export type HandoffResult =
  | { readonly ok: true; readonly plan: HandoffPlan }
  | { readonly ok: false; readonly error: HandoffError };

const SUPPORTED_HARNESSES = new Set([
  "claude",
  "claude-acp",
  "codex",
  "omo",
  "omo-compatible",
  "opencode",
  "agy",
  "agy-acp",
]);

const AGY_SINGLE_HOLDER_WARNING =
  "AGY conversations allow only a single active holder; web writes are locked until the terminal pane closes.";

const TAKEOVER_WARNING =
  "Exclusive terminal takeover locks web FAP writes for this thread until the terminal pane closes.";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /\s/.test(value);
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function trustedRuntimeRoots(extra: readonly string[] = []): string[] {
  const roots = new Set<string>();
  const add = (dir: string | undefined) => {
    if (dir === undefined || dir.trim() === "" || !isAbsolute(dir.trim())) return;
    roots.add(resolve(dir.trim()));
  };
  add(userHome());
  add(process.env["CODEX_HOME"]);
  add(process.env["XDG_RUNTIME_DIR"]);
  add(tmpdir());
  add("/tmp");
  add("/var/run");
  add("/run/user");
  for (const dir of extra) add(dir);
  return [...roots];
}

function isSafeLocalSocketPath(rawPath: string, extraTrustedDirs?: readonly string[]): boolean {
  if (rawPath === "" || rawPath.startsWith("-") || hasControlOrSpace(rawPath)) return false;
  if (rawPath.includes("?") || rawPath.includes("#")) return false;
  if (!isAbsolute(rawPath)) return false;
  const segments = rawPath.split(/[\\/]/);
  if (segments.includes("..")) return false;
  const normalized = normalize(resolve(rawPath));
  return trustedRuntimeRoots(extraTrustedDirs).some((root) => {
    if (normalized === root) return false;
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return normalized.startsWith(prefix);
  });
}

function isTrustedLoopbackUrl(raw: string, allowedProtocols: ReadonlySet<string>): boolean {
  if (raw === "" || raw.startsWith("-") || hasControlOrSpace(raw)) return false;
  if (raw.includes("?") || raw.includes("#")) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (!allowedProtocols.has(parsed.protocol)) return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.search !== "" || parsed.hash !== "") return false;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return false;
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

/**
 * Validates that a shared co-attach endpoint is strictly a trusted local loopback URL or a local unix socket path
 * under trusted runtime directories (no arbitrary remote URLs, no userinfo, no path traversal, no leading `-` flags).
 */
export function validateTrustedLocalEndpoint(
  kind: "socketUrl" | "rpcSocket" | "serverUrl",
  raw: string | undefined,
  extraTrustedDirs?: readonly string[],
): string | undefined {
  const value = nonEmpty(raw);
  if (value === undefined) return undefined;
  if (value.startsWith("-") || hasControlOrSpace(value)) return undefined;

  if (kind === "socketUrl") {
    if (value.startsWith("unix://")) {
      const sockPath = value.slice("unix://".length);
      return isSafeLocalSocketPath(sockPath, extraTrustedDirs) ? value : undefined;
    }
    return isTrustedLoopbackUrl(value, new Set(["ws:", "wss:", "http:", "https:"])) ? value : undefined;
  }

  if (kind === "rpcSocket") {
    const sockPath = value.startsWith("unix://") ? value.slice("unix://".length) : value;
    return isSafeLocalSocketPath(sockPath, extraTrustedDirs) ? value : undefined;
  }

  return isTrustedLoopbackUrl(value, new Set(["http:", "https:"])) ? value : undefined;
}

function buildLabels(info: HandoffThreadInfo, resolvedMode: ResolvedHandoffMode): Readonly<Record<string, string>> {
  return {
    [FAP_THREAD_LABEL]: info.thread,
    [FAP_HARNESS_LABEL]: info.harness,
    [FAP_HANDOFF_MODE_LABEL]: resolvedMode,
    [FAP_OWNER_ONLY_LABEL]: "1",
    "ovis.opener": "sdk",
  };
}

function fail(error: HandoffError): HandoffResult {
  return { ok: false, error };
}

function succeed(
  info: HandoffThreadInfo,
  mode: ResolvedHandoffMode,
  argv: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> | undefined,
  warning?: string,
): HandoffResult {
  const plan: HandoffPlan = {
    mode,
    argv,
    cwd,
    ...(env === undefined ? {} : { env }),
    labels: buildLabels(info, mode),
    requiresLock: mode === "takeover",
    ...(warning === undefined ? {} : { warning }),
  };
  return { ok: true, plan };
}

function canCoAttach(
  harness: string,
  surface: string | undefined,
  validated: { socketUrl: string | undefined; rpcSocket: string | undefined; serverUrl: string | undefined },
): boolean {
  if (harness === "codex") return surface === "app-server" && validated.socketUrl !== undefined;
  if (harness === "omo") return validated.rpcSocket !== undefined;
  if (harness === "opencode") return validated.serverUrl !== undefined;
  return false;
}

/**
 * Builds an empirically verified 3-tier FAP-to-`hc` terminal handoff plan:
 * - `auto`: prefers `co-attach` when a validated local trusted shared engine endpoint is active (`codex` on
 *   `app-server` with `socketUrl`, `omo` with `rpcSocket`, `opencode` with `serverUrl`), otherwise `fork`
 *   (non-destructive default). Never silently performs a destructive `takeover`.
 * - `co-attach`: attaches a live terminal client to the shared local engine without locking web writes.
 * - `fork`: opens an independent forked session in `hc` without disrupting the FAP thread.
 * - `takeover`: hands exclusive ownership to the `hc` terminal (`requiresLock: true`), using `--no-daemon` for `codex`.
 * Every handed-off pane is labeled `ovis.fap_owner_only="1"` so open LAN and Portal visitors are refused access.
 */
export function buildTerminalHandoff(info: HandoffThreadInfo, opts: HandoffOptions = {}): HandoffResult {
  const requestedMode: HandoffMode = opts.mode ?? "auto";
  const thread = nonEmpty(info.thread);
  if (thread === undefined) {
    return fail({ code: "missing_thread", message: "A non-empty thread id is required for terminal handoff.", mode: requestedMode });
  }

  const harness = nonEmpty(info.harness);
  if (harness === undefined || !SUPPORTED_HARNESSES.has(harness)) {
    return fail({
      code: "unsupported_harness",
      message: `Harness "${info.harness}" does not support terminal handoff.`,
      harness: info.harness,
      mode: requestedMode,
    });
  }

  const cwd = nonEmpty(info.cwd);
  if (cwd === undefined) {
    return fail({
      code: "missing_cwd",
      message: `Thread ${thread} has no working directory (cwd) recorded for terminal handoff.`,
      harness,
      mode: requestedMode,
    });
  }

  const sessionId = nonEmpty(info.session_id);
  if (sessionId === undefined) {
    return fail({
      code: "missing_session_id",
      message: `Thread ${thread} has no native session_id recorded for terminal handoff.`,
      harness,
      mode: requestedMode,
    });
  }

  const surface = nonEmpty(info.surface);
  const rawSocketUrl = nonEmpty(opts.socketUrl);
  const rawRpcSocket = nonEmpty(opts.rpcSocket);
  const rawServerUrl = nonEmpty(opts.serverUrl);

  const socketUrl = validateTrustedLocalEndpoint("socketUrl", rawSocketUrl, opts.trustedDirs);
  const rpcSocket = validateTrustedLocalEndpoint("rpcSocket", rawRpcSocket, opts.trustedDirs);
  const serverUrl = validateTrustedLocalEndpoint("serverUrl", rawServerUrl, opts.trustedDirs);

  const resolvedMode: ResolvedHandoffMode =
    requestedMode === "auto"
      ? (canCoAttach(harness, surface, { socketUrl, rpcSocket, serverUrl }) ? "co-attach" : "fork")
      : requestedMode;

  switch (resolvedMode) {
    case "co-attach": {
      if (harness === "codex") {
        if (rawSocketUrl !== undefined && socketUrl === undefined) {
          return fail({
            code: "invalid_shared_endpoint",
            message: "Codex co-attach requires a trusted local unix socket or loopback endpoint.",
            harness,
            mode: requestedMode,
            suggestedMode: "fork",
          });
        }
        if (surface !== "app-server" || socketUrl === undefined) {
          return fail({
            code: "missing_shared_endpoint",
            message: "Codex co-attach requires surface \"app-server\" and a shared local socketUrl.",
            harness,
            mode: requestedMode,
            suggestedMode: "fork",
          });
        }
        return succeed(info, "co-attach", ["codex", "resume", "--remote", socketUrl, sessionId], cwd, opts.env);
      }
      if (harness === "omo") {
        if (rawRpcSocket !== undefined && rpcSocket === undefined) {
          return fail({
            code: "invalid_shared_endpoint",
            message: "omo co-attach requires a trusted local unix socket path.",
            harness,
            mode: requestedMode,
            suggestedMode: "fork",
          });
        }
        if (rpcSocket === undefined) {
          return fail({
            code: "missing_shared_endpoint",
            message: "omo co-attach requires an active local rpcSocket path.",
            harness,
            mode: requestedMode,
            suggestedMode: "fork",
          });
        }
        return succeed(info, "co-attach", ["omo", "--attach", rpcSocket, "--session", sessionId], cwd, opts.env);
      }
      if (harness === "opencode") {
        if (rawServerUrl !== undefined && serverUrl === undefined) {
          return fail({
            code: "invalid_shared_endpoint",
            message: "opencode co-attach requires a trusted local loopback serverUrl.",
            harness,
            mode: requestedMode,
            suggestedMode: "takeover",
          });
        }
        if (serverUrl === undefined) {
          return fail({
            code: "missing_shared_endpoint",
            message: "opencode co-attach requires an active local serverUrl.",
            harness,
            mode: requestedMode,
            suggestedMode: "takeover",
          });
        }
        return succeed(info, "co-attach", ["opencode", "--server", serverUrl, "--session", sessionId], cwd, opts.env);
      }
      return fail({
        code: "unsupported_mode",
        message: `Harness "${harness}" does not support co-attach.`,
        harness,
        mode: requestedMode,
        suggestedMode: harness === "agy" || harness === "agy-acp" ? "takeover" : "fork",
      });
    }

    case "fork": {
      if (harness === "claude" || harness === "claude-acp") {
        return succeed(info, "fork", ["claude", "--resume", sessionId, "--fork-session"], cwd, opts.env);
      }
      if (harness === "codex") {
        const remoteSocket = surface === "app-server-own" ? undefined : socketUrl;
        const argv = remoteSocket !== undefined
          ? ["codex", "fork", "--remote", remoteSocket, sessionId]
          : ["codex", "fork", "--no-daemon", sessionId];
        return succeed(info, "fork", argv, cwd, opts.env);
      }
      if (harness === "omo" || harness === "omo-compatible") {
        return succeed(info, "fork", ["omo", "--fork", sessionId], cwd, opts.env);
      }
      return fail({
        code: "unsupported_mode",
        message: `Harness "${harness}" does not support non-destructive ${requestedMode === "auto" ? "auto/fork" : "fork"} handoff; request mode "takeover" explicitly.`,
        harness,
        mode: requestedMode,
        suggestedMode: "takeover",
      });
    }

    case "takeover": {
      if (harness === "claude" || harness === "claude-acp") {
        return succeed(info, "takeover", ["claude", "--resume", sessionId], cwd, opts.env, TAKEOVER_WARNING);
      }
      if (harness === "codex") {
        return succeed(info, "takeover", ["codex", "resume", "--no-daemon", sessionId], cwd, opts.env, TAKEOVER_WARNING);
      }
      if (harness === "omo" || harness === "omo-compatible") {
        return succeed(info, "takeover", ["omo", "--session", sessionId], cwd, opts.env, TAKEOVER_WARNING);
      }
      if (harness === "opencode") {
        return succeed(info, "takeover", ["opencode", "--session", sessionId, cwd], cwd, opts.env, TAKEOVER_WARNING);
      }
      if (harness === "agy" || harness === "agy-acp") {
        return succeed(info, "takeover", ["agy", "--conversation", sessionId], cwd, opts.env, AGY_SINGLE_HOLDER_WARNING);
      }
      return fail({
        code: "unsupported_harness",
        message: `Harness "${harness}" does not support takeover handoff.`,
        harness,
        mode: requestedMode,
      });
    }
  }
}
