import { NoHerdrCoreError, type ServedRuntime, setRuntime } from "./runtime.ts";
import type { RuntimeChoice } from "./runtime-choice.ts";

export interface StartedRuntime {
  /** the runtime this server serves: herdr after a fallback */
  choice: RuntimeChoice;
  served: ServedRuntime | null;
  fallback?: "no_herdr_core";
}

/**
 * Starts the runtime chooseRuntime picked. A herdr-core saved from Settings that no hc answers for
 * falls back to herdr.
 */
export async function startChosenRuntime(choice: RuntimeChoice, start: () => Promise<ServedRuntime | null>): Promise<StartedRuntime> {
  setRuntime(choice.runtime);
  try {
    return { choice, served: await start() };
  } catch (err) {
    const missing = choice.runtime === "herdr-core" && err instanceof NoHerdrCoreError ? "no_herdr_core" : null;
    if (choice.source !== "saved" || missing === null) throw err;
    console.error(`The ${choice.runtime} chosen in Settings cannot start (${err instanceof Error ? err.message : String(err)}); serving herdr.`);
    setRuntime("herdr");
    return { choice: { ...choice, runtime: "herdr" }, served: null, fallback: missing };
  }
}
