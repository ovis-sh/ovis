/**
 * Whose finish it is: an agent that works on a task another agent gave it (tasks.start, tasks.assign) tells its finish to
 * that agent, which goes on with it, finishes later and is alerted for then (packages/protocol/notify-policy.ts
 * `FinishAlert`). It decides this once for every way out: push and the chat webhook ask `alertOf`, and a page reads the
 * same word from the pane's row and frames.
 *
 * Nothing is guessed. A worker is a pane this run of Ovis sent a task to, as long as nobody typed into it since (an
 * answer to what it asked aside), no other turn followed, and the same agent and conversation are there. Its finish is
 * the giver's only once its report is in, and only while the giver is there and has a finish of its own to come: one that
 * does not go back to work within HEARD_WITHIN_MS will not tell anybody. In every other case the finish is alerted as
 * anybody's. Kept in memory only, so after a restart the finishes of the tasks from before it are too.
 *
 * Checked by formal/worker-finish.tla.ts.
 */
import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import { DELEGATION_ENDED, type Delegation } from "../../../packages/protocol/delegation.ts";
import { alertStatus, type FinishAlert } from "../../../packages/protocol/notify-policy.ts";
import type { AgentStatus, ServerMessage } from "../../../packages/protocol/protocol.ts";

/** How long the finish of a worker that reported waits for the agent that gave the task to go back to work. */
export const HEARD_WITHIN_MS = 5 * 60_000;

export interface WorkerFinishPorts {
  /** Whether the agent in the pane works, asks, or waits on its own background work: it has a finish still to come. */
  atWork(paneId: string): boolean;
  /** What `alertOf` answers for the pane is another. */
  changed(paneId: string): void;
  /** Runs `run` in `ms`; what it returns calls that off. */
  after(ms: number, run: () => void): () => void;
}

/** The last task a pane was given. */
interface Work {
  readonly task: string;
  giver: string;
  /** the task ended, whatever came of it */
  over: boolean;
  reported: boolean;
  /** the giver has a finish to come since the report */
  heard: boolean;
  /** at rest since the pane last worked */
  rested: boolean;
  /** the pane asks: what is typed there now answers it */
  asking: boolean;
  /** another turn followed the task's own */
  followed: boolean;
  /** somebody typed after the task's turn: the next turn is theirs, and no report makes it the task's again */
  typedAfter: boolean;
  /** calls off the wait for the giver */
  stop?: (() => void) | undefined;
}

export class WorkerFinishes {
  private readonly works = new Map<string, Work>();
  /**
   * The agents whose next finish has to speak for a worker that told them its own. True once one finished with every task
   * in: that finish did, and its next turn is about something else.
   */
  private readonly givers = new Map<string, boolean>();
  /** the tasks that are not over, each with the agent that gave it (null: no agent did) and how far its worker is */
  private readonly open = new Map<string, { giver: string | null; to: string; began: boolean; awaited: boolean }>();
  /** what was last said of each pane */
  private readonly said = new Map<string, FinishAlert>();

  constructor(private readonly ports: WorkerFinishPorts) {}

  /** How a finish of the pane is alerted now, when not as anybody's. */
  alertOf(paneId: string): FinishAlert | undefined {
    const work = this.works.get(paneId);
    if (work?.reported && !work.followed) return work.heard ? "told" : "held";
    return this.givers.has(paneId) && !this.waitsForTasks(paneId) ? "long" : undefined;
  }

  /** A task is waited for until its report is in, or its worker rests without one: that finish was anybody's, and no more may come. */
  private waitsForTasks(giver: string): boolean {
    for (const task of this.open.values()) if (task.giver === giver && task.awaited) return true;
    return false;
  }

  /** Every task the book lists (delegations.ts), after each change. */
  tasks(listed: readonly Delegation[]): void {
    for (const { task_id, from, from_agent, to, state } of listed) {
      if (task_id === undefined) continue;
      const ended = DELEGATION_ENDED.has(state);
      if (!this.open.has(task_id)) {
        if (ended) continue;
        const giver = from_agent === null ? null : from;
        this.open.set(task_id, { giver, to, began: false, awaited: true });
        this.drop(to);
        if (giver !== null) this.works.set(to, { task: task_id, giver, over: false, reported: false, heard: false, rested: true, asking: false, followed: false, typedAfter: false });
        continue;
      }
      if (!ended) continue;
      this.open.delete(task_id);
      const work = this.works.get(to);
      if (work?.task === task_id) work.over = true;
    }
    this.settle();
  }

  /** The worker's report is in: with it the giver hears of the finish. The turn it came in is the task's. */
  reported(task: string): void {
    const open = this.open.get(task);
    if (open) open.awaited = false;
    for (const work of this.works.values()) {
      if (work.task !== task || work.typedAfter) continue;
      work.reported = true;
      work.followed = false;
      if (this.ports.atWork(work.giver)) this.hears(work);
    }
    this.settle();
  }

  private hears(work: Work): void {
    work.heard = true;
    this.givers.set(work.giver, false);
  }

  /** What the host tells its pages (status.ts broadcastAll). */
  observe(message: ServerMessage): void {
    if (message.type === "pane-status") this.status(message.pane_id, alertStatus(message.agent_status, message.background_wait));
    else if (message.type === "pane-moved") this.moved(message.from, message.to);
  }

  /** `status`: as an alert takes it, so an agent that waits on its background work still works. */
  status(paneId: string, status: AgentStatus): void {
    if (this.works.size === 0 && this.givers.size === 0 && this.open.size === 0) return;
    const work = this.works.get(paneId);
    const busy = isAgentBusy(status);
    for (const task of this.open.values()) {
      if (task.to !== paneId) continue;
      if (busy) task.began = true;
      else if (task.began && isAgentAtRest(status)) task.awaited = false;
    }
    if (work) {
      work.asking = status === "blocked";
      if (busy && work.rested) {
        work.rested = false;
        if (work.over) work.followed = true;
      } else if (isAgentAtRest(status)) work.rested = true;
    }
    if (busy) {
      if (this.givers.get(paneId)) this.givers.delete(paneId);
      for (const other of this.works.values()) if (other.giver === paneId && other.reported && !other.followed && !other.heard) this.hears(other);
    } else if (this.givers.has(paneId) && isAgentAtRest(status) && !this.waitsForTasks(paneId)) this.givers.set(paneId, true);
    this.settle();
  }

  /**
   * Somebody typed into the pane, or sent it a message, that was not the task itself. While the task runs its finish is
   * then theirs. After its turn the finish at hand stays the task's, and the turn to come is theirs.
   */
  typed(paneId: string): void {
    const work = this.works.get(paneId);
    if (!work || work.asking) return;
    if (work.over && work.rested) work.typedAfter = true;
    else this.drop(paneId);
    this.settle();
  }

  /** Another agent or conversation is in the pane, or the pane is gone: it works for nobody, and hears nobody. */
  left(paneId: string): void {
    this.drop(paneId);
    this.givers.delete(paneId);
    for (const [worker, { giver }] of [...this.works]) if (giver === paneId) this.drop(worker);
    for (const task of this.open.values()) if (task.giver === paneId) task.giver = null;
    this.settle();
  }

  private moved(from: string, to: string): void {
    for (const map of [this.works, this.givers, this.said] as Map<string, unknown>[]) {
      if (!map.has(from)) continue;
      map.set(to, map.get(from));
      map.delete(from);
    }
    for (const work of this.works.values()) if (work.giver === from) work.giver = to;
    for (const task of this.open.values()) {
      if (task.giver === from) task.giver = to;
      if (task.to === from) task.to = to;
    }
  }

  /** The runtime was replaced: no pane ID names what it named. */
  clear(): void {
    for (const paneId of [...this.works.keys()]) this.drop(paneId);
    this.givers.clear();
    this.open.clear();
    this.said.clear();
  }

  private drop(paneId: string): void {
    this.works.get(paneId)?.stop?.();
    this.works.delete(paneId);
  }

  /** Starts and ends the waits for a giver, and tells whose answer is another now. */
  private settle(): void {
    for (const work of this.works.values()) {
      const waits = work.reported && work.rested && !work.heard && !work.followed;
      if (!waits) { work.stop?.(); work.stop = undefined; }
      else work.stop ??= this.ports.after(HEARD_WITHIN_MS, () => {
        // the pane may have another ID by now
        for (const [paneId, other] of this.works) if (other === work) this.drop(paneId);
        this.settle();
      });
    }
    for (const paneId of new Set([...this.works.keys(), ...this.givers.keys(), ...this.said.keys()])) {
      const now = this.alertOf(paneId);
      if (now === this.said.get(paneId)) continue;
      if (now === undefined) this.said.delete(paneId);
      else this.said.set(paneId, now);
      this.ports.changed(paneId);
    }
  }
}
