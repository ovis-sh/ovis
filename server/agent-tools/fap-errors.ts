import { isRecord } from "../../shared/harness-tool.ts";

type Json = Record<string, unknown>;
/** The FAP spec's error envelope (docs/fap.md): one of its codes, what to do next, and Ovis's own code in `details`. */
export type Failure = { readonly kind: "error"; readonly error: { code: string; message: string; next_action?: string; details?: Json } };
export const ok = (body: Json): Json => ({ kind: "ok", ...body });
export const fail = (code: string, message: string, next_action?: string, details?: Json): Failure =>
  ({ kind: "error", error: { code, message, ...(next_action && { next_action }), ...(details && { details }) } });
export const isFailure = (value: unknown): value is Failure => isRecord(value) && value.kind === "error" && isRecord(value.error);
export const ovisCode = (value: unknown): string | undefined =>
  isFailure(value) && isRecord(value.error.details) && typeof value.error.details.ovis_code === "string" ? value.error.details.ovis_code : undefined;

/** Ovis's refusal codes as the spec's, each with what to do next; Ovis's own code stays in `details.ovis_code`. */
const CODES: Readonly<Record<string, readonly [string, string?]>> = {
  bad_request: ["invalid_arguments", "Fix the arguments as the message says."],
  unknown_contract: ["invalid_arguments"],
  unknown_session: ["not_found", "List the threads with thread_list."],
  idempotency_conflict: ["idempotency_conflict", "Use a new idempotency_key."],
  tools_off: ["scope_denied", "Do not retry: a person turns agent tools on in Ovis."],
  not_granted: ["scope_denied", "Do not retry: a person decides in Ovis what this agent may do."],
  approval_required: ["scope_denied", "A person answers the card in Ovis; call again with the same idempotency_key to read its outcome."],
  depth_exceeded: ["scope_denied", "Do the task yourself: this agent may not start agents."],
  ancestor_target: ["scope_denied", "Address a thread you created."],
  self_target: ["scope_denied", "Address a thread you created."],
  not_owner: ["scope_denied", "Address a thread you created (thread_list)."],
  taken_over: ["scope_denied", "A person holds this thread: leave it to them."],
  time_limit: ["scope_denied", "Create a new thread for new work."],
  rate_limited: ["scope_denied", "Wait a minute, then call again."],
  waiting_human: ["scope_denied", "A person answers the child's card in Ovis: read the thread later (thread_read with wait_ms)."],
  busy: ["unsupported", "Send with delivery follow_up (or leave delivery out) to queue it behind the running turn, or wait for the turn to end (thread_read with wait_ms)."],
  queue_full: ["unsupported", "Wait for the queued turns to run (thread_read with wait_ms), then send again."],
  start_failed: ["harness_unavailable", "Pick another harness from harnesses()."],
  unavailable: ["device_unavailable", "Read the thread to confirm what happened before calling again."],
  unsupported: ["unsupported", "Open the agent's terminal in Ovis instead."],
};

/** Maps one of Ovis's internal refusal codes directly into the FAP spec's error envelope. */
export function refuse(ovis: string, message: string, reason?: string): Failure {
  const effectiveReason = reason ?? (ovis === "unavailable" ? "delivery_unknown" : undefined);
  // a pinned spec that changed is its own spec code; any other reason refines Ovis's mapped one
  const [mapped, advice] = effectiveReason === "driver_changed" ? ["driver_changed", "Restore the spec file, or create a new thread."] : CODES[ovis] ?? ["unsupported"];
  return fail(mapped, message, advice, { ovis_code: ovis, ...(effectiveReason && { reason: effectiveReason }) });
}

/** Overrides the spec code or next_action of an existing Failure (e.g. model_not_found, thinking_level_unsupported). */
export function overrideFailure(failure: Failure, code?: string, next_action?: string): Failure {
  return fail(code ?? failure.error.code, failure.error.message, next_action ?? failure.error.next_action, failure.error.details);
}
