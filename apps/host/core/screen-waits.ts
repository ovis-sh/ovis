import type { AgentStatus } from "../../../packages/protocol/protocol.ts";

/** What a queued message was refused for, where herdr reports the agent at rest throughout and tells no event when it ends. */
export interface ScreenWait {
  /** the pane's status before the refusal, which left it read blocked, and the mark of that reading */
  readonly before: AgentStatus;
  readonly mark: number;
  /** a look at whether it has ended */
  readonly over: () => Promise<boolean>;
  /** how long it is looked for */
  readonly forMs: number;
  /** a program has the agent's terminal: only this wait lets the queue go, whatever says the agent is at rest meanwhile */
  readonly terminal?: true;
}

/**
 * One wait per pane for such an end: looked for again and again, then the pane's queue is let go. `holds` says before each
 * step whether a message is still queued behind the refusal: a status event since moves the mark, and the queue goes on as
 * that event says. A refusal while the wait runs (an event drained the queue meanwhile) is the one it answers from then on,
 * within the time left to it; past that nothing is looked at any more, and the queue waits for the pane's next event. A
 * look that fails says nothing: it is made again.
 */
export class ScreenWaits {
  private readonly waits = new Map<string, ScreenWait & { readonly deadline: number }>();

  constructor(
    private readonly holds: (paneId: string, wait: ScreenWait) => boolean,
    private readonly letGo: (paneId: string, wait: ScreenWait) => void,
    private readonly everyMs: number,
    private readonly pause: (ms: number) => Promise<void> = Bun.sleep,
    private readonly now: () => number = Date.now,
  ) {}

  /** The queue still waits for the agent's terminal. */
  forTerminal(paneId: string): boolean { return this.waits.get(paneId)?.terminal === true; }

  begin(paneId: string, wait: ScreenWait): void {
    const running = this.waits.get(paneId);
    const deadline = wait.forMs === Infinity ? Infinity : Math.min(running?.deadline ?? Infinity, this.now() + wait.forMs);
    this.waits.set(paneId, { ...wait, deadline });
    if (running === undefined) void this.look(paneId);
  }

  private async look(paneId: string): Promise<void> {
    while (this.now() < this.waits.get(paneId)!.deadline) {
      await this.pause(this.everyMs);
      const wait = this.waits.get(paneId)!;
      if (!this.holds(paneId, wait)) break;
      if (!await wait.over().catch(() => false)) continue;
      // refused again meanwhile, for a screen this look says nothing of
      if (this.waits.get(paneId) !== wait) continue;
      if (!this.holds(paneId, wait)) break;
      this.waits.delete(paneId);
      this.letGo(paneId, wait);
      return;
    }
    this.waits.delete(paneId);
  }
}
