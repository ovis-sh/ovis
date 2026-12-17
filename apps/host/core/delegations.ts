/**
 * The tasks agents in this PC's panes hand to agents in other panes (packages/protocol/delegation.ts). The book owns
 * each task from its creation to its end: it pins the target conversation once, sends the task once through the
 * existing guarded Chat send (`send`, the task id as its command key), follows it by that send's task receipt
 * (task-receipts.ts) and its target's own status, and ends it on its own deadline. It refuses a loop, a reused key, a
 * target that asks its person something, and a cancel that is not the delegator's; a cancel interrupts at most once.
 * Kept in memory only. With no task it runs nothing: its one timer exists only while a task does.
 */
import {
  DELEGATION_ENDED, DELEGATION_REFUSALS,
  type Delegation, type DelegationRefusal, type DelegationState, type DelegationsFrame,
} from "../../../packages/protocol/delegation.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import type { TaskReceipt } from "../../../packages/protocol/session-turn.ts";

export class DelegationRefused extends Error {
  constructor(readonly code: DelegationRefusal, readonly status: number) { super(DELEGATION_REFUSALS[code]); }
}

/** The target as the host confirmed it when the task was made: the send and every interrupt hold to it. */
export interface DelegationPin {
  readonly binding: string;
  readonly terminal: string;
  readonly agent: string;
  /** the agent's process in front of the pane then, when the host saw one */
  readonly pid: number | null;
}

/** How the send ended: the target took it, it was refused before anything was typed, or the PC cannot tell. */
export type SendResult = { readonly sent: true } | { readonly refused: { readonly code: string; readonly message: string } } | { readonly unknown: true };

export interface Sending {
  /** stop the send where it is: a write not yet made is never made (the send then ends refused) */
  abort(): void;
  readonly done: Promise<SendResult>;
}

export interface DelegationPorts {
  /** the pane shows a card that waits for its person (an approval or a question) */
  waiting(paneId: string): boolean;
  /** how many times a person typed into the pane (input.ts personTyped) */
  typed(paneId: string): number;
  /** sends `text` to `paneId` through the existing guarded Chat send, bound to `binding`, under `id` as its command key */
  send(order: { readonly id: string; readonly paneId: string; readonly text: string; readonly binding: string }): Sending;
  /**
   * The pane's interrupt, as the SDK's: Ctrl+C in the pane's input lane. `confirm` runs inside that lane before the
   * write (the pane still runs the pinned agent), and `still` again right before it. False: nothing was written.
   */
  interrupt(paneId: string, check: { readonly confirm: () => Promise<boolean>; readonly still: () => boolean }): Promise<boolean>;
  /** the pane still shows the pinned terminal with the pinned agent's process in front */
  occupant(paneId: string, pin: DelegationPin): Promise<boolean>;
  /** the runtime as it is now: the returned check fails once it was replaced */
  lifetime(): () => boolean;
  publish(frame: DelegationsFrame): void;
  now(): number;
  newId(): string;
  /** runs `run` at `at` (the host's clock); the returned function cancels it */
  schedule(at: number, run: () => void): () => void;
}

interface Entry {
  delegation: Delegation;
  readonly hash: string;
  readonly key: string;
  readonly pin: DelegationPin;
  readonly lifetime: () => boolean;
  /** the target's agent status as the roster read it at the start and its status changes told it since */
  status: string;
  /** the task's waiting flag as last told: a change is a change of the task */
  waiting: boolean;
  /** the send, while it is on its way */
  sending?: Sending | undefined;
  /** settles once the send ended and its result is in the record */
  readonly sent: Promise<void>;
  /** what the target had been sent when the task reached it: anything after is another's (cancel) */
  typedAt?: number;
  superseded?: boolean;
  /** typed with no turn the agent names (Claude, Pi): the task follows the target's own status instead */
  untracked?: boolean;
  /** a cancel is on its way; `end` is a turn end its receipt told meanwhile, applied once the cancel is decided */
  cancelling?: { end?: DelegationState } | undefined;
  /** the one interrupt of this task was written */
  interrupted?: boolean;
}

const RECEIPT_STATE: Record<TaskReceipt["state"], DelegationState> = {
  sent: "sent", accepted: "accepted", started: "working",
  finished: "done", failed: "failed", cancelled: "cancelled", outcome_unknown: "unknown",
};

/** How long an ended task stays listed, and how many tasks the book holds at most. */
export const DELEGATION_KEEP_MS = 10 * 60_000;
export const DELEGATION_LIMIT = 64;
/** How long a task may stay without a change before the PC calls its end unknown: accepted and not run, or running. */
export const DELEGATION_IDLE_MS = 10 * 60_000;
export const DELEGATION_RUN_MS = 2 * 60 * 60_000;
/** Readers waiting for a change at once: one more is answered with what is there now. */
export const DELEGATION_WAITERS = 64;
const SUMMARY_CHARS = 80;

export class DelegationBook {
  private readonly entries = new Map<string, Entry>();
  private readonly keys = new Map<string, string>();
  private readonly waits = new Set<() => void>();
  private readonly paneWaits = new Set<{ readonly paneId: string; readonly wake: () => void }>();
  /** the keys of tasks being made now (an `open` launching its agent), with what each was asked */
  private readonly making = new Map<string, string>();
  private clock = 0;
  private timer: { at: number; cancel: () => void } | undefined;
  private pruning = false;

  constructor(private readonly ports: DelegationPorts) {}

  list(paneId?: string): Delegation[] {
    const all = [...this.entries.values()].map((entry) => this.shown(entry));
    return paneId === undefined ? all : all.filter(({ from, to }) => from === paneId || to === paneId);
  }

  get(id: string): Delegation | undefined {
    const entry = this.entries.get(id);
    return entry && this.shown(entry);
  }

  /** Whether any task is not over: none, and the routes and the hooks have nothing to look at. */
  open(): boolean {
    for (const { delegation } of this.entries.values()) if (!DELEGATION_ENDED.has(delegation.state)) return true;
    return false;
  }

  /**
   * Settles at the next change of any task, or when `signal` ends: a reader that waits asks no one in the meantime.
   * False when too many readers wait already: that one is answered at once.
   */
  changed(signal: AbortSignal): Promise<void> | false {
    if (this.waits.size >= DELEGATION_WAITERS) return false;
    return new Promise((resolve) => {
      const done = () => { this.waits.delete(done); signal.removeEventListener("abort", done); resolve(); };
      if (signal.aborted) return resolve();
      this.waits.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  /** Settles at the next frame about `paneId` the host tells its pages (its status, a move, a new roster), or at `signal`. */
  paneChanged(paneId: string, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const waiter = { paneId, wake: () => { this.paneWaits.delete(waiter); signal.removeEventListener("abort", waiter.wake); resolve(); } };
      if (signal.aborted) return resolve();
      this.paneWaits.add(waiter);
      signal.addEventListener("abort", waiter.wake, { once: true });
    });
  }

  /**
   * Holds `key` while its task is made by a longer way (an agent launched first): the same key meanwhile is refused,
   * so one request launches one agent. The returned function lets it go.
   */
  reserve(from: string, key: string, request: unknown): () => void {
    const slot = JSON.stringify([from, key]);
    if (this.making.has(slot)) throw new DelegationRefused("in_progress", 409);
    this.making.set(slot, JSON.stringify(request));
    return () => { this.making.delete(slot); };
  }

  /** A pane runs a task delegated to it that is not over: its cards are its person's to answer. */
  runsDelegated(paneId: string): boolean {
    for (const { delegation } of this.entries.values()) if (delegation.to === paneId && !DELEGATION_ENDED.has(delegation.state)) return true;
    return false;
  }

  /**
   * The task `from` made under `key`, when it made one: the same request answers it (and its send, never repeated),
   * another request under the key is refused. Asked before anything is opened or sent.
   */
  replay(from: string, key: string, request: unknown): { delegation: Delegation; sent: Promise<void> } | undefined {
    this.prune();
    const id = this.keys.get(JSON.stringify([from, key]));
    const entry = id === undefined ? undefined : this.entries.get(id);
    if (!entry) return undefined;
    if (entry.hash !== JSON.stringify(request)) throw new DelegationRefused("key_reused", 409);
    return { delegation: this.shown(entry), sent: entry.sent };
  }

  /**
   * Records a task `from` hands to the pinned target and sends it, once. `request` is what the caller asked, for its
   * key (replay). Refused, nothing is recorded and nothing is sent.
   */
  delegate(from: string, to: string, message: string, key: string, request: unknown,
    roster: { from: string | null; to: string | null; status?: string }, pin: DelegationPin): { delegation: Delegation; sent: Promise<void>; replayed: boolean } {
    const replayed = this.replay(from, key, request);
    if (replayed) return { ...replayed, replayed: true };
    const making = this.making.get(JSON.stringify([from, key]));
    if (making !== undefined && making !== JSON.stringify(request)) throw new DelegationRefused("key_reused", 409);
    if (from === to) throw new DelegationRefused("self", 409);
    if (this.leadsTo(to, from)) throw new DelegationRefused("loop", 409);
    if (this.ports.waiting(to)) throw new DelegationRefused("waiting", 409);
    if (this.entries.size >= DELEGATION_LIMIT) throw new DelegationRefused("limit", 429);
    const now = this.tick();
    const delegation: Delegation = {
      id: this.ports.newId(), from, from_agent: roster.from, to, to_agent: roster.to,
      summary: summaryOf(message), state: "sent", created_at: now, updated_at: now,
    };
    const sending = this.ports.send({ id: delegation.id, paneId: to, text: message, binding: pin.binding });
    let entry!: Entry;
    const sent = sending.done.then((result) => this.sendEnded(entry, result), () => this.sendEnded(entry, { unknown: true }));
    entry = { delegation, hash: JSON.stringify(request), key, pin, lifetime: this.ports.lifetime(), status: roster.status ?? "unknown",
      waiting: false, sending, sent };
    this.entries.set(delegation.id, entry);
    this.keys.set(JSON.stringify([from, key]), delegation.id);
    this.publish();
    return { delegation, sent, replayed: false };
  }

  private sendEnded(entry: Entry, result: SendResult): void {
    entry.sending = undefined;
    if (this.entries.get(entry.delegation.id) !== entry) return;
    // the target took it: its receipt (task-receipts.ts) moved the task already, or will
    if ("sent" in result) {
      if (entry.delegation.state === "sent") this.update(entry, { state: "accepted" });
      return;
    }
    if (entry.delegation.state !== "sent") return;
    // refused before anything was typed: a cancel's refusal is the cancel's, any other the task's failure
    if ("refused" in result) this.update(entry, entry.cancelling ? { state: "cancelled" } : { state: "failed", refused: { code: result.refused.code, message: result.refused.message } });
    else this.update(entry, { state: "unknown" });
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

  /** A send's receipt changed (TaskReceipts.watch). The book's own sends move their task; any other's supersedes. */
  receipt(receipt: TaskReceipt): void {
    const own = this.entries.get(receipt.request_id);
    if (own && own.delegation.to === receipt.pane_id) {
      if (receipt.state === "accepted" && own.typedAt === undefined) own.typedAt = this.ports.typed(receipt.pane_id);
      if (receipt.state === "accepted") this.supersede(receipt.pane_id, own);
      if (receipt.state === "outcome_unknown" && own.delegation.state !== "working" && own.delegation.turn_id === undefined
        && own.delegation.state !== "sent") {
        // typed with no turn named: the task stays open, following the target's status (observe), which may run it already
        own.untracked = true;
        if (own.status === "working" || own.status === "blocked") this.update(own, { state: "working" });
        return;
      }
      const state = RECEIPT_STATE[receipt.state];
      if (own.cancelling && DELEGATION_ENDED.has(state)) {
        // decided by the cancel on its way: cancelled if its interrupt was written, this end otherwise
        own.cancelling.end = state;
        return;
      }
      this.update(own, { state, ...(receipt.turn_id === undefined ? {} : { turn_id: receipt.turn_id }) });
      return;
    }
    // another send the target accepted after a task: an interrupt now could stop that one instead
    if (receipt.state === "accepted") this.supersede(receipt.pane_id, undefined);
  }

  private supersede(paneId: string, by: Entry | undefined): void {
    for (const entry of this.entries.values()) {
      if (entry === by || entry.delegation.to !== paneId || entry.typedAt === undefined || DELEGATION_ENDED.has(entry.delegation.state)) continue;
      entry.superseded = true;
    }
  }

  /**
   * What the host tells its pages (status.ts broadcastAll): a target's status moves its tasks and their waiting flag,
   * a pane herdr moved takes its tasks along, and a pane that ended ends the tasks it ran.
   */
  observe(message: ServerMessage): void {
    for (const waiter of [...this.paneWaits]) {
      const about = message.type === "pane-status" || message.type === "pane-exited" ? message.pane_id
        : message.type === "session-changed" || message.type === "pane-moved" ? waiter.paneId : null;
      if (about === waiter.paneId) waiter.wake();
    }
    if (this.entries.size === 0) return;
    if (message.type === "pane-moved") {
      for (const entry of this.entries.values()) {
        const { from, to } = entry.delegation;
        if (from === message.from || to === message.from) {
          entry.delegation = { ...entry.delegation, ...(from === message.from ? { from: message.to } : {}), ...(to === message.from ? { to: message.to } : {}) };
          this.update(entry, {});
        }
      }
      return;
    }
    if (message.type === "pane-exited") {
      for (const entry of this.entries.values()) {
        if (entry.delegation.to !== message.pane_id || DELEGATION_ENDED.has(entry.delegation.state)) continue;
        entry.sending?.abort();
        this.update(entry, { state: "unknown" });
      }
      return;
    }
    if (message.type !== "pane-status") return;
    const status = message.agent_status;
    for (const entry of this.entries.values()) {
      const { delegation } = entry;
      if (delegation.to !== message.pane_id || DELEGATION_ENDED.has(delegation.state)) continue;
      entry.status = status;
      if (entry.untracked && (status === "working" || status === "blocked") && delegation.state === "accepted") this.update(entry, { state: "working" });
      else if (entry.untracked && (status === "idle" || status === "done") && delegation.state === "working") this.update(entry, { state: "unknown" });
      else if (this.waitingNow(entry) !== entry.waiting) this.update(entry, {});
    }
  }

  /** The runtime was replaced: no pane ID names what it named. Every task not over ends; its send stops where it is. */
  runtimeReplaced(): void {
    for (const entry of this.entries.values()) {
      if (DELEGATION_ENDED.has(entry.delegation.state)) continue;
      entry.sending?.abort();
      this.update(entry, { state: "unknown" });
    }
  }

  /**
   * Stops a task: by its delegator (`by`) or a person (`by` undefined). A send still on its way is stopped there; a
   * running task gets the target's interrupt once, only while that turn is the task's and the pinned agent still
   * runs it, rechecked right before the write. One that ended is only marked taken back when asked.
   */
  async cancel(id: string, by: string | undefined, takeBack: boolean): Promise<Delegation> {
    const entry = this.entries.get(id);
    if (!entry) throw new DelegationRefused("not_found", 404);
    if (by !== undefined && by !== entry.delegation.from) throw new DelegationRefused("not_delegator", 403);
    const back = takeBack ? { taken_back: true as const } : {};
    if (DELEGATION_ENDED.has(entry.delegation.state) || entry.interrupted || entry.cancelling) {
      // one interrupt per task: a second cancel answers what the first did
      if (takeBack && !entry.delegation.taken_back) this.update(entry, back);
      return this.shown(entry);
    }
    if (entry.sending) {
      entry.cancelling = {};
      entry.sending.abort();
      await entry.sent;
      entry.cancelling = undefined;
      // the abort was in time (nothing typed: `cancelled`), or the send failed or went unconfirmed meanwhile
      if (DELEGATION_ENDED.has(entry.delegation.state)) {
        if (takeBack) this.update(entry, back);
        return this.shown(entry);
      }
    }
    const supersededNow = () => entry.superseded === true || (entry.typedAt !== undefined && this.ports.typed(entry.delegation.to) !== entry.typedAt);
    if (supersededNow()) throw new DelegationRefused("superseded", 409);
    // accepted and not running yet (queued behind another turn, or typed and not taken up): an interrupt would stop that
    if (entry.delegation.state !== "working") throw new DelegationRefused("not_running", 409);
    // a card asks its person: a key now would answer it. They answer, or stop the turn, in the target's own Chat
    if (entry.status === "blocked") throw new DelegationRefused("asks_person", 409);
    // the target itself must show the turn running, in the runtime and pane the task was made in, right up to the
    // write: an agent at rest takes Ctrl+C as quit
    const running = () => entry.lifetime() && entry.status === "working" && entry.delegation.state === "working"
      && !entry.interrupted && !supersededNow() && this.entries.get(id) === entry;
    if (!running()) throw new DelegationRefused("not_running", 409);
    const cancelling: { end?: DelegationState } = {};
    entry.cancelling = cancelling;
    let written = false;
    try {
      written = await this.ports.interrupt(entry.delegation.to, { still: running, confirm: () => this.ports.occupant(entry.delegation.to, entry.pin) });
    } finally {
      entry.cancelling = undefined;
    }
    if (!written) {
      // nothing was written: a turn end told meanwhile is the task's own end, never a cancel
      if (cancelling.end !== undefined) this.update(entry, { state: cancelling.end });
      throw new DelegationRefused("not_running", 409);
    }
    entry.interrupted = true;
    // a turn the agent named ends as its receipt says (an end told during the write is the cancel's, unless it finished);
    // for one it names none, the interrupt is all the PC can tell
    const end = cancelling.end === "done" ? "done" : cancelling.end !== undefined || entry.untracked ? "cancelled" : undefined;
    this.update(entry, { cancel_requested: true, ...(end ? { state: end } : {}), ...back });
    return this.shown(entry);
  }

  private tick(): number {
    this.clock = Math.max(this.ports.now(), this.clock + 1);
    return this.clock;
  }

  private update(entry: Entry, change: Partial<Pick<Delegation, "state" | "turn_id" | "cancel_requested" | "taken_back" | "refused">>): void {
    const ended = DELEGATION_ENDED.has(entry.delegation.state);
    // a task's end is told once: a later receipt of its send changes nothing, as a later report changes no receipt
    const { state, ...rest } = change;
    // later than every change before, of any task: a reader waiting past what it saw (`since`) never misses one
    entry.delegation = { ...entry.delegation, ...rest, ...(state !== undefined && !ended ? { state } : {}), updated_at: this.tick() };
    entry.waiting = this.waitingNow(entry);
    this.publish();
  }

  private waitingNow(entry: Entry): boolean {
    return !DELEGATION_ENDED.has(entry.delegation.state) && (entry.status === "blocked" || this.ports.waiting(entry.delegation.to));
  }

  private shown(entry: Entry): Delegation {
    return this.waitingNow(entry) ? { ...entry.delegation, waiting: true } : entry.delegation;
  }

  /** Ends the tasks past their deadline and drops the ended ones kept long enough; then waits for the next deadline only. */
  private prune(): void {
    if (this.pruning) return;
    this.pruning = true;
    try { this.pruneNow(); } finally { this.pruning = false; }
  }

  private pruneNow(): void {
    const now = this.ports.now();
    let next = Infinity;
    for (const [id, entry] of this.entries) {
      const { state, updated_at } = entry.delegation;
      if (DELEGATION_ENDED.has(state)) {
        if (updated_at + DELEGATION_KEEP_MS <= now) {
          this.entries.delete(id);
          this.keys.delete(JSON.stringify([entry.delegation.from, entry.key]));
          this.publishOnly();
          continue;
        }
        next = Math.min(next, updated_at + DELEGATION_KEEP_MS);
        continue;
      }
      // the send has its own deadline (its port); a task left accepted, or running, past its own ends unknown
      if (entry.sending) continue;
      const deadline = updated_at + (state === "working" ? DELEGATION_RUN_MS : DELEGATION_IDLE_MS);
      if (deadline <= now) {
        this.update(entry, { state: "unknown" });
        next = Math.min(next, entry.delegation.updated_at + DELEGATION_KEEP_MS);
      } else next = Math.min(next, deadline);
    }
    this.arm(next);
  }

  private arm(at: number): void {
    if (this.timer?.at === at) return;
    this.timer?.cancel();
    this.timer = at === Infinity ? undefined : { at, cancel: this.ports.schedule(at, () => { this.timer = undefined; this.prune(); }) };
  }

  private publishOnly(): void {
    this.ports.publish({ type: "delegations", delegations: this.list() });
    for (const wake of [...this.waits]) wake();
  }

  private publish(): void {
    this.publishOnly();
    this.prune();
  }
}

function summaryOf(message: string): string {
  const line = message.trim().split("\n", 1)[0]!.trim();
  return line.length <= SUMMARY_CHARS ? line : `${line.slice(0, SUMMARY_CHARS - 1)}…`;
}
