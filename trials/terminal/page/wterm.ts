// wterm (@wterm/dom with its Ghostty core) as it comes from npm, set up to look like today's engine.
// It has no links by address or file path, and its grid is its own: `rows` reads the cells in the shape the others give.
import { GhosttyCore } from "@wterm/ghostty";
import { WTerm, type CellData } from "@wterm/dom";
import { terminalLineHeight } from "../../../apps/web/src/lib/terminalLineHeight.ts";
import type { ScreenCell, ScreenLine, ScreenRows } from "../../../apps/web/src/lib/terminalScreen.ts";
import { ANSI, COLORS, FONT_SIZE, fontStackForOthers, realGpu, type Engine, type EngineOptions } from "./engine.ts";

const ansi = Object.values(ANSI);
const rgb = (color: string): number => parseInt(color.slice(1, 7), 16);

function cellOf(cell: CellData): ScreenCell {
  const flag = (bit: number): number => cell.flags & bit;
  return {
    getChars: () => cell.chars ?? (cell.char > 32 ? String.fromCodePoint(cell.char) : cell.width === 0 ? "" : " "), getWidth: () => cell.width ?? 1,
    isBold: () => flag(0x01), isDim: () => flag(0x02), isItalic: () => flag(0x04), isUnderline: () => flag(0x08), isInverse: () => flag(0x20), isInvisible: () => flag(0x40), isStrikethrough: () => flag(0x80), isOverline: () => 0,
    isFgDefault: () => cell.fgRgb === undefined && cell.fg === 256, isBgDefault: () => cell.bgRgb === undefined && cell.bg === 256,
    isFgRGB: () => cell.fgRgb !== undefined, isBgRGB: () => cell.bgRgb !== undefined, getFgColor: () => cell.fgRgb ?? cell.fg, getBgColor: () => cell.bgRgb ?? cell.bg,
  };
}

export async function openWterm(host: HTMLElement, options: EngineOptions): Promise<Engine> {
  host.className = "wterm-host";
  const fontFamily = fontStackForOthers();
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = `${FONT_SIZE}px ${fontFamily}`;
  const box = probe.measureText("W");
  const charHeight = Math.ceil(box.fontBoundingBoxAscent + box.fontBoundingBoxDescent), ratio = devicePixelRatio || 1;
  const rowHeight = Math.floor(Math.ceil(charHeight * ratio) * terminalLineHeight(charHeight, FONT_SIZE, ratio, 1)) / ratio;
  const style: Record<string, string> = {
    "--term-font-family": fontFamily, "--term-font-size": `${FONT_SIZE}px`, "--term-row-height": `${rowHeight}px`, "--term-fg": COLORS.foreground!, "--term-bg": COLORS.background!, "--term-cursor": COLORS.cursor!,
    ...Object.fromEntries(ansi.map((color, index) => [`--term-color-${index}`, color])),
  };
  for (const [name, value] of Object.entries(style)) host.style.setProperty(name, value);
  const core = await GhosttyCore.load({ wasmPath: "wterm.wasm", scrollbackLines: options.scrollback, foregroundColor: COLORS.foreground!, backgroundColor: COLORS.background! });
  const listeners: ((data: string) => void)[] = [];
  const renderer = options.renderer === "webgl" || (options.renderer === "auto" && !options.phone && realGpu()) ? "webgl" : "dom";
  const term = new WTerm(host, { core, cols: options.cols, rows: options.rows, autoResize: false, renderer, announceOutput: options.screenReader ?? false, onData: (data) => { for (const listener of listeners) listener(data); } });
  await term.init();
  term.setThemeColors({ foreground: rgb(COLORS.foreground!), background: rgb(COLORS.background!), cursor: rgb(COLORS.cursor!), palette: ansi.map(rgb) });
  // the program's links: wterm draws them as <a> and lets the browser follow them
  host.addEventListener("click", (event) => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>("a.term-link");
    if (link && !event.defaultPrevented) { event.preventDefault(); options.onLink?.("osc8", link.href); }
  });

  const lineAt = (y: number): ScreenLine | undefined => {
    const history = core.getScrollbackCount();
    if (y < 0 || y >= history + term.rows) return undefined;
    const at = (x: number): CellData | undefined => x < 0 || x >= term.cols ? undefined : y < history ? core.getScrollbackCell(history - 1 - y, x) : core.getCell(y - history, x);
    const wraps = y < history ? core.getScrollbackRowMetadata(history - 1 - y) : core.getRowMetadata(y - history);
    return {
      isWrapped: wraps?.continuesPrevious ?? false, length: term.cols,
      getCell: (x) => { const cell = at(x); return cell && cellOf(cell); },
      hyperlink: (x) => at(x)?.linkUri ?? null,
      translateToString: (trimRight = false, from = 0, to = term.cols) => {
        let text = "";
        for (let x = from; x < to; x++) { const cell = at(x); if (cell) text += cellOf(cell).getChars(); }
        return trimRight ? text.trimEnd() : text;
      },
    };
  };
  const rows = (): ScreenRows => {
    const history = core.getScrollbackCount(), cursor = core.getCursor();
    return { length: history + term.rows, baseY: history, viewportY: history, cursorX: cursor.col, cursorY: cursor.row, getLine: lineAt, getNullCell: () => cellOf(core.getCell(0, 0)) };
  };
  return {
    name: "wterm", raw: term, rows, textarea: host.querySelector("textarea")!, renderer: () => renderer === "webgl" ? "webgl2" : "dom",
    term: { get cols() { return term.cols; }, get rows() { return term.rows; }, buffer: { get active() { return Object.assign(rows(), { type: core.usingAltScreen() ? "alternate" : "normal" }); } } },
    // parsed when write returns; drawn on the next frame
    write: (data) => { term.write(data); return Promise.resolve(); },
    // the element an app lays out: without it wterm shows history above a grid that got shorter
    resize: (cols, rows) => { term.resize(cols, rows); host.style.height = `${rows * rowHeight}px`; },
    fit: () => ({ cols: Math.floor(host.clientWidth / (term as unknown as { _charWidth: number })._charWidth), rows: Math.floor(host.clientHeight / rowHeight) }),
    screen: () => {
      const drawn = [...host.querySelectorAll<HTMLElement>(".term-row")].slice(-term.rows).map((row) => row.getBoundingClientRect());
      const top = drawn[0]!, last = drawn.at(-1)!;
      return new DOMRect(top.x, top.y, (term as unknown as { _charWidth: number })._charWidth * term.cols, last.bottom - top.y);
    },
    viewTop: () => Math.round(host.scrollTop / rowHeight), selected: () => term.getSelectionText() ?? "",
    onData: (listener) => void listeners.push(listener),
    dispose: () => { term.destroy(); host.removeAttribute("style"); host.replaceChildren(); },
  };
}
