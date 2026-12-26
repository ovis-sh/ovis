// What every terminal is to the trial, and what all are set up with: the same font, size, theme, contrast and history.
import { HANGUL_FAMILY, measurableFontStack, TERMINAL_FONT_STACK } from "../../../apps/web/src/lib/fontFamily.ts";
import { DEFAULT_DARK_ANSI } from "../../../apps/web/src/lib/ghostty/ansiPalette.ts";
import type { ScreenRows } from "../../../apps/web/src/lib/terminalScreen.ts";
import { terminalColors } from "../../../apps/web/src/lib/themes.ts";

/** "+input": the engine with Ovis's own input layer (apps/web/src/lib/terminalInput) in place of its own */
export type EngineName = "ovis" | "xterm" | "wterm" | "xterm-beta" | "xterm+input" | "wterm+input";
export interface EngineOptions {
  phone: boolean;
  cols: number;
  rows: number;
  /** lines of history kept on the page: herdr-core streams have it, herdr 1's do not */
  scrollback: number;
  /** what draws: "auto" is what Ovis picks today (WebGL2 with a real GPU on a computer, else DOM) */
  renderer: "auto" | "dom" | "webgl";
  screenReader?: boolean;
  onLink?: (kind: string, target: string) => void;
}
export interface Engine {
  readonly name: EngineName;
  /** the grid in the shape Ovis's screen readers take */
  readonly term: { readonly cols: number; readonly rows: number; readonly buffer: { readonly active: unknown } };
  /** the terminal itself, for a check that asks it something of its own */
  readonly raw: unknown;
  readonly textarea: HTMLTextAreaElement;
  readonly rows: () => ScreenRows;
  readonly renderer: () => string;
  /** resolves once the bytes are parsed */
  write(data: string): Promise<void>;
  resize(cols: number, rows: number): void;
  /** the grid that fits the host */
  fit(): { cols: number; rows: number };
  /** the first buffer row in view */
  viewTop(): number;
  /** the text a person selected and would copy */
  selected(): string;
  /** where the screen's rows are drawn, history left out */
  screen(): DOMRect;
  onData(listener: (data: string) => void): void;
  dispose(): void;
}

export const FONT_SIZE = 13;
/** the pages load the bundled font before they open a terminal */
export const fontStack = (): string => measurableFontStack(TERMINAL_FONT_STACK);
/** Today's engine enlarges a Hangul letter to its two cells itself. The others draw a font as it is, so they get
 *  the same letters 16% larger from the stylesheet (run/serve.ts), or Korean stands spread apart in them. */
export const fontStackForOthers = (): string => fontStack().replaceAll(`"${HANGUL_FAMILY}"`, `"${HANGUL_FAMILY} Wide"`);
export const COLORS = terminalColors("codex", "dark");
const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"];
/** today's engine fills the 16 colours a theme leaves out; xterm.js would fill in its own */
export const ANSI = Object.fromEntries(NAMES.map((name, index) => [name, DEFAULT_DARK_ANSI[index]!]));

/** the same rule Ovis uses (ghostty/rendererPick.ts): a CPU rasterizer is slower than DOM rows */
export function gpuName(): string {
  const gl = document.createElement("canvas").getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
}
export function realGpu(): boolean {
  const name = gpuName();
  return name !== "" && !/swiftshader|llvmpipe|softpipe|lavapipe|software rasterizer|microsoft basic render/i.test(name);
}

