import type { Terminal } from "@xterm/xterm";
import type { WTerm } from "@wterm/dom";
import { type Engine, type EngineName, type EngineOptions } from "./engine.ts";
import { withOurInput } from "./ourInput.ts";
import { openOvis } from "./ovis.ts";
import { openWterm } from "./wterm.ts";
import { openXterm } from "./xterm.ts";
import { openXtermBeta } from "./xtermBeta.ts";

export async function openEngine(name: EngineName, host: HTMLElement, options: EngineOptions): Promise<Engine> {
  if (name === "ovis") return openOvis(host, options);
  if (name === "xterm-beta") return openXtermBeta(host, options);
  const engine = name.startsWith("xterm") ? openXterm(host, options) : await openWterm(host, options);
  if (name === "xterm+input") {
    const term = engine.raw as Terminal;
    return withOurInput(engine, term.element!, host.querySelector<HTMLElement>(".xterm-screen")!, () => ({
      applicationCursorKeys: term.modes.applicationCursorKeysMode, bracketedPaste: term.modes.bracketedPasteMode, sendFocus: term.modes.sendFocusMode, alternateScreen: term.buffer.active.type === "alternate",
    }));
  }
  if (name === "wterm+input") {
    const core = (engine.raw as WTerm).bridge!;
    return withOurInput(engine, host, host, () => ({
      applicationCursorKeys: core.cursorKeysApp(), bracketedPaste: core.bracketedPaste(), sendFocus: core.focusEvents?.() ?? false, alternateScreen: core.usingAltScreen(),
    }));
  }
  return engine;
}
