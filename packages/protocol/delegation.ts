/**
 * A task an agent in one pane hands to the agent in another pane of the same PC (feature "delegations"). The host keeps
 * them in memory only: a PC that restarted knows none. The send is an ordinary Chat send to a verified target, sent
 * with the delegation's `id` as its command key, so its state is that send's task receipt (session-turn.ts):
 *
 * `sent`: the host has the task and no receipt yet. `accepted`: the target pane took the message (typed or queued).
 * `working`: the agent took it as the turn `turn_id` (Codex names one; no other agent does yet). Then how it ended:
 * `done`, `failed` or `cancelled` as that turn did, or `unknown` when the PC cannot see the end (the agent names no
 * turn, or the send went unconfirmed). `unknown` is never a guess at success: read the target's conversation.
 * `waiting`: the target asks its person something (an approval or a question card) while the task is not over. Only a
 * person answers it: the delegator cannot (DELEGATED_APPROVAL).
 */
export type DelegationState = "sent" | "accepted" | "working" | "done" | "failed" | "cancelled" | "unknown";

export interface Delegation {
  readonly id: string;
  /** the delegator's pane, and its agent when the roster named one */
  readonly from: string;
  readonly from_agent: string | null;
  /** the pane that runs the task */
  readonly to: string;
  readonly to_agent: string | null;
  /** the task's first line, shortened: what the cards on both panes show */
  readonly summary: string;
  readonly state: DelegationState;
  readonly waiting?: true;
  readonly turn_id?: string;
  /** a cancel typed the target's interrupt; the state follows once its turn ends (`cancelled` at once for an agent that names none) */
  readonly cancel_requested?: true;
  /** the delegator took the task back: no one waits on it any more */
  readonly taken_back?: true;
  /** the host's clock, in milliseconds */
  readonly created_at: number;
  readonly updated_at: number;
}

export const DELEGATION_ENDED: ReadonlySet<DelegationState> = new Set(["done", "failed", "cancelled", "unknown"]);

/** Every delegation the host keeps, whole, after each change; an empty list once none is left. */
export interface DelegationsFrame {
  readonly type: "delegations";
  readonly delegations: readonly Delegation[];
}

/** POST /api/delegations/create. `target` is the binding of the target's row in sessions.list (`target.binding`). */
export interface DelegateRequest {
  readonly from: string;
  readonly to: string;
  readonly target: string;
  readonly message: string;
  /** the delegator's idempotency key: the same key with the same task answers the delegation it made, sending nothing */
  readonly key: string;
}

/**
 * The delegation, and how to send it: one immediate agent-only submit to `to` with `expected_target` = the request's
 * target, `command_key` = `id`, on a socket opened with `receipt_resume_id` = `id`. `replayed`: the key was used before;
 * submit with the same command key again, and the host's receipt says whether it already went.
 */
export interface DelegateAccepted {
  readonly delegation: Delegation;
  readonly replayed?: true;
}

/** POST /api/delegations/cancel. `by`: the delegator's pane; a person's page names none. */
export interface DelegationCancelRequest {
  readonly id: string;
  readonly by?: string;
  readonly take_back?: boolean;
}

/**
 * The header the SDK's HTTP transport sends on each request (`sdk`): what an agent's or a script's SDK call asks, never
 * an Ovis window's page. While a pane runs a delegated task, its approvals, text and keys are refused to such a call.
 */
export const SDK_CLIENT_HEADER = "x-ovis-client";

export const DELEGATIONS_PATH = "/api/delegations";
export const DELEGATE_PATH = "/api/delegations/create";
export const DELEGATION_CANCEL_PATH = "/api/delegations/cancel";
/** The longest a delegations read may wait for a change (`wait_ms`). */
export const DELEGATION_WAIT_MAX_MS = 60_000;

/** A delegation the delegator cannot make or change. Each code is answered before anything is typed. */
export const DELEGATION_REFUSALS = {
  self: "A pane cannot delegate to itself.",
  loop: "That pane is already working on a task from this one, directly or through others: a delegation back would loop.",
  key_reused: "This key belongs to another task. Use a new key for a new task.",
  target_required: "This pane offers no verified target. Use Terminal for it.",
  waiting: "The target is asking its person something. Delegate after they answer it.",
  not_found: "This PC knows no such delegated task (it may have restarted, or the task ended long ago).",
  not_delegator: "Only the pane that delegated this task, or a person, can cancel it.",
  not_running: "The target is not running the task now (it waits behind another turn, or has not taken it up): an interrupt would stop something else. Read its conversation, or use its Chat or Terminal.",
  asks_person: "The target is asking its person something now: they answer it, or stop the turn, in its Chat or Terminal.",
  superseded: "Another message reached the target after this task, so its interrupt would stop something else. Use the target's Chat or Terminal.",
  limit: "Too many delegated tasks are open on this PC.",
  approval: "This pane runs a delegated task: its approvals and questions are its person's to answer, in Chat or Terminal.",
} as const;
export type DelegationRefusal = keyof typeof DELEGATION_REFUSALS;
