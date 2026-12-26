// One engine alone, as a page would load it: what is downloaded, and how long until the first text is painted.
import type { Engine, EngineOptions } from "./engine.ts";
import { loadRecording } from "./recording.ts";

export async function start(open: (host: HTMLElement, options: EngineOptions) => Engine | Promise<Engine>): Promise<void> {
  const phone = innerWidth < 700;
  const recording = await loadRecording(`claude-${phone ? "phone" : "desktop"}-core`);
  const engine = await open(document.getElementById("host")!, { phone, ...recording.size, scrollback: 10_000, renderer: "auto" });
  const from = performance.now();
  await engine.write(recording.events.map((event) => (event[1] === "o" ? event[2] : "")).join(""));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  Object.assign(window, { started: { shown: performance.now(), sinceOpen: performance.now() - from } });
}
