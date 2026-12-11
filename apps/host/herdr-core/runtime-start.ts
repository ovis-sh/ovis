import type { RuntimeFallback } from "../../../packages/protocol/machines.ts";
import { NoHerdrCoreError, type ServedRuntime, setRuntime, StateFolderRefusal } from "./runtime.ts";
import type { RuntimeChoice } from "./runtime-choice.ts";

export interface StartedRuntime {
  /** the runtime this server serves: herdr after a fallback */
  choice: RuntimeChoice;
  served: ServedRuntime | null;
  fallback?: RuntimeFallback;
}

/**
 * Starts the runtime chooseRuntime picked. A herdr-core that cannot start falls back to herdr, so the
 * server stays up and Settings can say why, unless OVIS_RUNTIME named it (the desktop app serves its
 * own herdr-core and nothing else) or the state folder was refused: nothing may be served from it.
 */
export async function startChosenRuntime(choice: RuntimeChoice, start: () => Promise<ServedRuntime | null>): Promise<StartedRuntime> {
  setRuntime(choice.runtime);
  try {
    return { choice, served: await start() };
  } catch (err) {
    if (choice.runtime !== "herdr-core" || choice.source === "env" || err instanceof StateFolderRefusal) throw err;
    const saved = choice.source === "saved";
    console.error(`The herdr-core ${saved ? "chosen in Settings" : `found on this PC (${choice.reason})`} cannot start (${err instanceof Error ? err.message : String(err)}); serving herdr.`);
    setRuntime("herdr");
    return { choice: { ...choice, runtime: "herdr" }, served: null, fallback: saved && err instanceof NoHerdrCoreError ? "no_herdr_core" : "herdr_core_failed" };
  }
}
