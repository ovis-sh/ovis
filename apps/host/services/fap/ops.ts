import type { FapSocketPath } from "../../../../packages/fap-link/socket.ts";

/**
 * Each registry op's retry class, from the public schema (sisyphuslabs/fap at 4a91ea6, schema/ops.json `retry`): a
 * `read` lost after its line was written is sent once more on a fresh pipe; a `write` never is.
 */
export const RETRY: Readonly<Record<string, "read" | "write">> = {
  thread_create: "write", thread_send: "write", thread_interrupt: "write", thread_retract: "write",
  thread_set_model: "write", thread_set_reasoning: "write", thread_close: "write", thread_list: "read",
  thread_read: "read", thread_rename: "write", request_answer: "write", thread_config_get: "read",
  thread_config_set: "read", sessions: "read", session_delete: "write", account_login: "write",
  account_logout: "write", harnesses: "read", models: "read", fleet: "read", devices: "read", install: "write",
  entity_cancel: "write",
};

/**
 * The ops a browser may call through /ws/fap: the registry's ops at access `read` or `operate`. The two at `full`
 * (`install`, `session_delete`) and the internal ones (`hello`, `thread_receipt`, `fleet_local`) are refused, so an op
 * upstream adds later is refused until it is listed here.
 */
export const OFFERED: ReadonlySet<string> = new Set(Object.keys(RETRY).filter((op) => op !== "install" && op !== "session_delete"));

/**
 * The ops a read-only / watch-only `/ws/fap` socket may call: strictly passive reads that stay within workspace scope.
 * Explicitly excludes `models` (spawns CLIs), `sessions` (crosses workspaces), `thread_config_get`, and all mutating ops.
 */
export const READ_OFFERED: ReadonlySet<string> = new Set(["thread_list", "thread_read", "harnesses"]);

/**
 * Mutating ops targeting a specific thread. Refused with FAP `writes_held` while the thread is locked for exclusive
 * terminal takeover.
 */
export const MUTATING_THREAD_OPS: ReadonlySet<string> = new Set([
  "thread_send",
  "thread_interrupt",
  "thread_retract",
  "thread_set_model",
  "thread_set_reasoning",
  "thread_config_set",
  "thread_close",
  "thread_rename",
  "request_answer",
  "entity_cancel",
]);

/** Environment variable that opts into local FAP terminal handoff/takeover (OFF by default). */
export const OVIS_EXPERIMENTAL_FAP_HANDOFF = "OVIS_EXPERIMENTAL_FAP_HANDOFF";

export const FAP_FEATURE_DISABLED_CODE = "feature_disabled";
export const FAP_FEATURE_DISABLED_MESSAGE =
  "FAP terminal handoff is disabled by default; set OVIS_EXPERIMENTAL_FAP_HANDOFF=1 to opt in";

/**
 * Whether local FAP terminal handoff/release routes and hub lock reconciliation are enabled.
 * Strictly OFF by default unless explicitly opted in via `ServerOptions.experimentalFapHandoff` or env.
 */
export function experimentalFapHandoffEnabled(
  override?: boolean,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (override !== undefined) return override === true;
  const raw = env[OVIS_EXPERIMENTAL_FAP_HANDOFF];
  return raw === "1" || raw === "true";
}
export const FAP_SOCKET_PATH = "/ws/fap" satisfies FapSocketPath;

/** Target namespace for FAP thread push and seen notifications (`fap:<threadId>`). */
export const FAP_TARGET_PREFIX = "fap:";

/** Seen-store epoch for FAP thread finishes (outlives herdr restarts). */
export const FAP_SEEN_EPOCH = "fap";

/** Persisted handoff lock and explicit-release tombstone filename under `stateDir`. */
export const FAP_HANDOFF_LOCKS_FILE = "fap-handoff-locks.json";

export function fapTarget(threadId: string): string {
  return `${FAP_TARGET_PREFIX}${threadId}`;
}

export function isFapTarget(paneId: string): boolean {
  return paneId.startsWith(FAP_TARGET_PREFIX);
}

/** The ops that carry `env_given` (fap/docs/protocol/link.mdx "call request"); no other op does. */
export const ENV_GIVEN_OPS: ReadonlySet<string> = new Set(["thread_create", "thread_send", "thread_interrupt", "harnesses", "models", "thread_receipt"]);
