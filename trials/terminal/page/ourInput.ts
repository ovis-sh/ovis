// Ovis's input layer on another terminal: does the typing code need today's engine? Keys, input methods and paste go
// through it; the mouse stays the terminal's own.
import { TerminalInput } from "../../../apps/web/src/lib/terminalInput/input.ts";
import { FONT_SIZE, fontStack, type Engine } from "./engine.ts";

interface Modes { applicationCursorKeys: boolean; bracketedPaste: boolean; sendFocus: boolean; alternateScreen: boolean }

export function withOurInput(engine: Engine, host: HTMLElement, screen: HTMLElement, modes: () => Modes): Engine {
  const own = engine.textarea;
  const cell = () => { const box = engine.screen(); return { width: box.width / engine.term.cols, height: box.height / engine.term.rows }; };
  const at = (x: number, y: number) => { const rows = engine.rows(); return rows.getLine(rows.baseY + y)?.getCell(x); };
  const input = new TerminalInput({
    element: host, screen, cols: () => engine.term.cols, rows: () => engine.term.rows, cell,
    cursor: () => { const rows = engine.rows(); return rows.viewportY === rows.baseY ? { x: rows.cursorX, y: rows.cursorY } : null; },
    cellWidth: (x, y) => at(x, y)?.getWidth() === 2 ? 2 : 1, cellText: (x, y) => at(x, y)?.getChars().trim() ?? "",
    modes: () => ({ applicationKeypad: false, mouseProtocol: "none", mouseEncoding: "default", ...modes() }),
    font: () => ({ family: fontStack(), size: FONT_SIZE }), hasScrollback: () => !modes().alternateScreen,
  });
  // whatever focuses the terminal's own field means ours
  own.tabIndex = -1;
  own.addEventListener("focus", () => input.focus());
  const listeners: ((data: string) => void)[] = [];
  input.onData((data) => { for (const listener of listeners) listener(data); });
  return {
    ...engine, name: `${engine.name}+input` as Engine["name"], textarea: input.textarea,
    write: async (data) => { await engine.write(data); requestAnimationFrame(() => input.drawn(true)); },
    onData: (listener) => { listeners.push(listener); engine.onData(listener); },
    dispose: () => { input.dispose(); engine.dispose(); },
  };
}
