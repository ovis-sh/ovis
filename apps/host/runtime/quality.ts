// Optional local diagnostics. A real host owns one runtime. No browser, pane or session identifiers,
// timestamps, prompt text or error strings enter a bucket. No writes on the delivery path.
import type { TelemetryRuntime } from "../../../packages/protocol/telemetry.ts";

type Outcome = "launch_started" | "launch_failed" | "submit_accepted" | "submit_refused" | "model_in_terminal"
  | "move_committed" | "move_rolled_back" | "move_interrupted";
type Counts = Partial<Record<Outcome, number>>;
let active: Counts | undefined;

export function countRuntime(outcome: Outcome): void {
  if (active) active[outcome] = Math.min(9999, (active[outcome] ?? 0) + 1);
}

/** The telemetry switch and the separate local opt-in must both allow this interval. */
export function localQuality(runtime: TelemetryRuntime, allowed: () => boolean, write = (line: string) => console.info(line)) {
  let counts: Counts = {};
  const flush = (stop = false) => {
    const previous = counts;
    if (active === previous) active = undefined;
    counts = {};
    try {
      if (!allowed()) return;
      if (!stop) active = counts;
      if (Object.keys(previous).length) write(JSON.stringify({ event: "runtime.quality", runtime, counts: previous }));
    } catch { /* A diagnostic failure must leave terminal delivery alone. */ }
  };
  flush();
  const timer = setInterval(flush, 60_000);
  timer.unref?.();
  return {
    reset() {
      if (active === counts) active = undefined;
      counts = {};
    },
    stop() { clearInterval(timer); flush(true); },
  };
}
