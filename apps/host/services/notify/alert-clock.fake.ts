import type { AlertClock } from "./alert-run.ts";

export interface HandClock extends AlertClock {
  waiting(): number;
  /** Runs what is due until `time`, all that is due at one moment together, and lets each settle. */
  to(time: number): Promise<void>;
}

const microtasks = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };

/** Test support, never served: a clock for alerts that a test moves by hand. `settle`: what a timer began is over. */
export function handClock(settle: () => Promise<unknown> = microtasks): HandClock {
  let at = 0;
  const timers = new Set<{ readonly due: number; readonly run: () => void }>();
  return {
    now: () => at,
    after(ms, run) {
      const timer = { due: at + ms, run };
      timers.add(timer);
      return () => { timers.delete(timer); };
    },
    waiting: () => timers.size,
    async to(time) {
      await microtasks();
      for (;;) {
        const next = Math.min(...[...timers].map((timer) => timer.due));
        if (next > time) break;
        at = Math.max(at, next);
        for (const timer of [...timers]) if (timer.due === next && timers.delete(timer)) timer.run();
        await settle();
      }
      at = time;
    },
  };
}
