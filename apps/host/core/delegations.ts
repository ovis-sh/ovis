/**
 * The tasks agents in this PC's panes handed to agents in other panes (packages/protocol/delegation.ts). The book holds
 * no text, socket or lease: it records who delegated what to whom, follows each task by its send's task receipt
 * (task-receipts.ts), and refuses a loop, a reused key, a target that asks its person something, and a cancel that is
 * not the delegator's. Kept in memory only. Nothing here runs on a timer: with no delegation it does nothing at all.
 */
import {
  DELEGATION_ENDED, DELEGATION_REFUSALS,
  type Delegation, type DelegationRefusal, type DelegationState, type DelegationsFrame,
} from "../../../packages/protocol/delegation.ts";
import type { TaskReceipt } from "../../../packages/protocol/session-turn.ts";

export class DelegationRefused extends Error {
  constructor(readonly code: DelegationRefusal, readonly status: number) { super(DELEGATION_REFUSALS[code]); }
}

export interface DelegationPorts {
  /** the pane shows a card that waits for its person (an approval or a question) */
  waiting(paneId: string): boolean;
  /** how many times a person typed into the pane (input.ts personTyped) */
  typed(paneId: string): number;
  /**
   * The pane's interrupt, as the SDK's: the same Ctrl+C a person sends, written only while `still()` holds, which is
   * asked again right before the write. False: it no longer held, and nothing was written.
   */
  interrupt(paneId: string, still: () => boolean): Promise<boolean>;
  publish(frame: DelegationsFrame): void;
  now(): number;
  newId(): string;
}

interface Entry {
  delegation: Delegation;
  hash: string;
  key: string;
  /** what the target had been sent when the task reached it: anything after is another's (cancel) */
  typedAt?: number;
  superseded?: boolean;
  /** typed with no turn the agent names (Claude, Pi, agy): the task follows the target's own status instead */
  untracked?: boolean;
  /** the target's agent status as the roster read it at the start and its status changes told it since */
  status: string;
  /** a cancel is on its way: the end its receipt tells next is the cancel's */
  cancelling?: boolean;
}

const RECEIPT_STATE: Record<TaskReceipt["state"], DelegationState> = {
  sent: "sent", accepted: "accepted", started: "working",
  finished: "done", failed: "failed", cancelled: "cancelled", outcome_unknown: "unknown",
};

/** How long an ended task stays listed, and how many tasks the book holds at most. */
export const DELEGATION_KEEP_MS = 10 * 60_000;
export const DELEGATION_LIMIT = 64;
/** How long a task may wait for its send's first receipt: the SDK's own submit gives up well before (terminals.ts). */
export const DELEGATION_SEND_MS = 2 * 60_000;
const SUMMARY_CHARS = 80;

export class DelegationBook {
  private readonly entries = new Map<string, Entry>();
  private readonly keys = new Map<string, string>();
  private readonly waits = new Set<() => void>();

  constructor(private readonly ports: DelegationPorts) {}

  list(paneId?: string): Delegation[] {
    const all = [...this.entries.values()].map(({ delegation }) => this.shown(delegation));
    return paneId === undefined ? all : all.filter(({ from, to }) => from === paneId || to === paneId);
  }

  get(id: string): Delegation | undefined {
    const entry = this.entries.get(id);
    return entry && this.shown(entry.delegation);
  }

  /** Settles at the next change of any task, or when `signal` ends: a reader that waits asks no one in the meantime. */
  changed(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { this.waits.delete(done); signal.removeEventListener("abort", done); resolve(); };
      if (signal.aborted) return resolve();
      this.waits.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  /** The task waits for its delegator's send: only that socket's receipts are kept for it (machine-routes.ts). */
  awaitsSend(id: string): boolean {
    return this.entries.get(id)?.delegation.state === "sent";
  }

  /** A pane runs a task delegated to it that is not over: its cards are its person's to answer. */
  runsDelegated(paneId: string): boolean {
    for (const { delegation } of this.entries.values()) if (delegation.to === paneId && !DELEGATION_ENDED.has(delegation.state)) return true;
    return false;
  }

  /**
   * Records a task `from` hands to `to`, or answers the one the same key made. Refused, nothing is recorded and
   * nothing is typed: the caller sends the task itself (protocol DelegateAccepted) once this answered.
   */
  create(from: string, to: string, message: string, key: string, roster: { from: string | null; to: string | null; status?: string }): { delegation: Delegation; replayed: boolean } {
    this.prune();
    const hash = JSON.stringify([to, message]);
    const known = this.keys.get(JSON.stringify([from, key]));
    const before = known === undefined ? undefined : this.entries.get(known);
    if (before) {
      if (before.hash !== hash) throw new DelegationRefused("key_reused", 409);
      return { delegation: this.shown(before.delegation), replayed: true };
    }
    if (from === to) throw new DelegationRefused("self", 409);
    if (this.leadsTo(to, from)) throw new DelegationRefused("loop", 409);
    if (this.ports.waiting(to)) throw new DelegationRefused("waiting", 409);
    if (this.entries.size >= DELEGATION_LIMIT) throw new DelegationRefused("limit", 429);
    const now = this.ports.now();
    const delegation: Delegation = {
      id: this.ports.newId(), from, from_agent: roster.from, to, to_agent: roster.to,
      summary: summaryOf(message), state: "sent", created_at: now, updated_at: now,
    };
    this.entries.set(delegation.id, { delegation, hash, key, status: roster.status ?? "unknown" });
    this.keys.set(JSON.stringify([from, key]), delegation.id);
    this.publish();
    return { delegation, replayed: false };
  }

  /** Whether `from` is, directly or through other open tasks, working for `to`: a task from `from` to `to` would loop. */
  private leadsTo(to: string, from: string): boolean {
    const seen = new Set<string>();
    const workers = [from];
    while (workers.length > 0) {
      const pane = workers.pop()!;
      if (seen.has(pane)) continue;
      seen.add(pane);
      for (const { delegation } of this.entries.values()) {
        if (delegation.to !== pane || DELEGATION_ENDED.has(delegation.state)) continue;
        if (delegation.from === to) return true;
        workers.push(delegation.from);
      }
    }
    return false;
  }

  /** A send's receipt changed (TaskReceipts.watch). Only the book's own sends, by their command key and target, count. */
  receipt(receipt: TaskReceipt): void {
    const own = this.entries.get(receipt.request_id);
    if (own && own.delegation.to === receipt.pane_id) {
      if (receipt.state === "accepted" && own.typedAt === undefined) own.typedAt = this.ports.typed(receipt.pane_id);
      if (receipt.state === "outcome_unknown" && own.delegation.state === "accepted" && own.delegation.turn_id === undefined) {
        // typed with no turn named: the task stays open, following the target's status (paneStatus)
        own.untracked = true;
        return;
      }
      this.update(own, {
        state: (own.cancelling || own.delegation.cancel_requested) && receipt.state === "outcome_unknown" ? "cancelled" : RECEIPT_STATE[receipt.state],
        ...(receipt.turn_id === undefined ? {} : { turn_id: receipt.turn_id }),
      });
      return;
    }
    // another send the target accepted after the task: an interrupt now could stop that one instead
    if (receipt.state !== "accepted") return;
    for (const entry of this.entries.values()) {
      if (entry.delegation.to === receipt.pane_id && entry.typedAt !== undefined && !DELEGATION_ENDED.has(entry.delegation.state)) entry.superseded = true;
    }
  }

  /**
   * The target's agent status changed (the status hub's pane-status). It moves only a task typed with no turn named:
   * running is `working`, and a rest after that ends it `unknown` (its turn is over; whether the task is, its reply says).
   */
  paneStatus(paneId: string, status: string): void {
    for (const entry of this.entries.values()) {
      const { delegation } = entry;
      if (delegation.to !== paneId || DELEGATION_ENDED.has(delegation.state)) continue;
      entry.status = status;
      if (!entry.untracked) continue;
      if ((status === "working" || status === "blocked") && delegation.state === "accepted") this.update(entry, { state: "working" });
      else if ((status === "idle" || status === "done") && delegation.state === "working") this.update(entry, { state: "unknown" });
    }
  }

  /**
   * Stops a task: by its delegator (`by`) or a person (`by` undefined). A running task gets the target's interrupt,
   * unless something else reached the target after it; one that ended is only marked taken back when asked.
   */
  async cancel(id: string, by: string | undefined, takeBack: boolean): Promise<Delegation> {
    const entry = this.entries.get(id);
    if (!entry) throw new DelegationRefused("not_found", 404);
    const { delegation } = entry;
    if (by !== undefined && by !== delegation.from) throw new DelegationRefused("not_delegator", 403);
    if (DELEGATION_ENDED.has(delegation.state)) {
      if (takeBack) this.update(entry, { taken_back: true });
      return this.shown(entry.delegation);
    }
    if (delegation.state === "sent") {
      // the delegator's send has not reached the target: it is stopped where it is, and a receipt after this is ignored
      this.update(entry, { state: "cancelled", ...(takeBack ? { taken_back: true } : {}) });
      return this.shown(entry.delegation);
    }
    const supersededNow = () => entry.superseded === true || (entry.typedAt !== undefined && this.ports.typed(delegation.to) !== entry.typedAt);
    if (supersededNow()) throw new DelegationRefused("superseded", 409);
    // accepted and not running yet (queued behind another turn, or typed and not taken up): an interrupt would stop that
    if (delegation.state !== "working") throw new DelegationRefused("not_running", 409);
    // a card asks its person: a key now would answer it. They answer, or stop the turn, in the target's own Chat
    if (entry.status === "blocked") throw new DelegationRefused("asks_person", 409);
    // the target itself must show the turn running, right up to the write: an agent at rest takes Ctrl+C as quit
    const running = () => entry.status === "working" && entry.delegation.state === "working" && !supersededNow();
    if (!running()) throw new DelegationRefused("not_running", 409);
    entry.cancelling = true;
    let sent = false;
    try {
      sent = await this.ports.interrupt(delegation.to, running);
    } finally {
      if (!sent) entry.cancelling = false;
    }
    if (!sent) throw new DelegationRefused("not_running", 409);
    // a turn the agent named ends as its receipt says; for one it names none, the interrupt is all the PC can tell
    this.update(entry, { cancel_requested: true, ...(entry.untracked ? { state: "cancelled" } : {}), ...(takeBack ? { taken_back: true } : {}) });
    return this.shown(entry.delegation);
  }

  private update(entry: Entry, change: Partial<Pick<Delegation, "state" | "turn_id" | "cancel_requested" | "taken_back">>): void {
    const ended = DELEGATION_ENDED.has(entry.delegation.state);
    // a task's end is told once: a later receipt of its send changes nothing, as a later report changes no receipt
    const { state, ...rest } = change;
    // strictly later than the last: a reader waiting past what it saw (`since`) never misses a change in the same millisecond
    const updated_at = Math.max(this.ports.now(), entry.delegation.updated_at + 1);
    const next = { ...entry.delegation, ...rest, ...(state !== undefined && !ended ? { state } : {}), updated_at };
    entry.delegation = next;
    this.publish();
  }

  private shown(delegation: Delegation): Delegation {
    // a send no receipt ever answered (the delegator never sent it, or its socket had no receipts): the PC cannot tell
    if (delegation.state === "sent" && this.ports.now() - delegation.created_at > DELEGATION_SEND_MS) return { ...delegation, state: "unknown" };
    return !DELEGATION_ENDED.has(delegation.state) && this.ports.waiting(delegation.to) ? { ...delegation, waiting: true } : delegation;
  }

  private prune(): void {
    const old = this.ports.now() - DELEGATION_KEEP_MS;
    let pruned = false;
    for (const [id, entry] of this.entries) {
      if (!DELEGATION_ENDED.has(entry.delegation.state) || entry.delegation.updated_at > old) continue;
      this.entries.delete(id);
      this.keys.delete(JSON.stringify([entry.delegation.from, entry.key]));
      pruned = true;
    }
    if (pruned) this.publish();
  }

  private publish(): void {
    this.ports.publish({ type: "delegations", delegations: this.list() });
    for (const wake of [...this.waits]) wake();
  }
}

function summaryOf(message: string): string {
  const line = message.trim().split("\n", 1)[0]!.trim();
  return line.length <= SUMMARY_CHARS ? line : `${line.slice(0, SUMMARY_CHARS - 1)}…`;
}
