import type { MuxClock } from "./relay-mux-engine.ts";

export function deferred<T>() { return Promise.withResolvers<T>(); }

/** `what` names the event in the timeout's message, so a run that times out says which wait it was. */
export async function bounded<T>(promise: Promise<T>, milliseconds = 10_000, what?: string | (() => string)): Promise<T> {
  const failure = deferred<T>();
  const timer = setTimeout(() => failure.reject(new Error(what === undefined ? "Relay test event timed out" : `Relay test event timed out: ${typeof what === "function" ? what() : what}`)), milliseconds);
  try { return await Promise.race([promise, failure.promise]); }
  finally { clearTimeout(timer); }
}

/** Deliver timers in deadline order, including timers their callbacks schedule before the target time. */
export class TestClock implements MuxClock {
  private time = 0;
  private next = 0;
  readonly tasks = new Map<number, { at: number; callback: () => void }>();
  now(): number { return this.time; }
  setTimeout(callback: () => void, milliseconds: number): () => void {
    const id = ++this.next;
    this.tasks.set(id, { at: this.time + milliseconds, callback });
    return () => { this.tasks.delete(id); };
  }
  advance(milliseconds: number): void {
    const target = this.time + milliseconds;
    let budget = 100_000;
    for (;;) {
      const next = [...this.tasks].filter(([, task]) => task.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      if (--budget === 0) throw new Error("Timer did not quiesce");
      this.time = next[1].at;
      this.tasks.delete(next[0]);
      next[1].callback();
    }
    this.time = target;
  }
}
