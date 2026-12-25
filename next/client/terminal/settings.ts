import { type Colors, type KeyBarItem, keyBarFloats, recordedKeyBar, storedKeyBar } from "../../../packages/terminal/index.ts";
import { remember } from "../remember.ts";
import { all, brought, font, saved, touch } from "../settings.ts";

/** The settings of the terminal a person made in the old client, from where it keeps them, and read as it reads them (its lib/settings.ts). */
const within = (value: unknown, least: number, most: number): number | null => typeof value === "number" && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : null;
const chosen = <T,>(key: string, otherwise: T): boolean | T => { const value = saved(key); return typeof value === "boolean" ? value : otherwise; };
const isKept = (stored: unknown): stored is Record<string, unknown> => typeof stored === "object" && stored !== null && "value" in stored;

const SIZE_KEY = "ovis:terminal-font-size";
export const SIZES = { least: 9, most: 22 };
const sizeOf = (value: unknown): number | null => { const size = within(value, SIZES.least, SIZES.most); return size && Math.round(size); };
/** The defaults of old versions, which every save of theirs wrote into the record. */
const WRITTEN = [11, 12, 13, 14];
/** The size somebody chose. An older tab knows only the record: what that says is a choice where it is not what this one's own key last said it was. */
function chosenSize(): number | null {
  const size = saved(SIZE_KEY), recorded = sizeOf(all["terminalFontSize"]);
  if (!isKept(size)) return recorded === 13 || recorded === 14 ? null : recorded;
  const mirrored = sizeOf(size["mirrored"]);
  return recorded !== null && mirrored !== null && recorded !== mirrored && !WRITTEN.includes(recorded) ? recorded : sizeOf(size["value"]);
}
/** A screen so small has smaller letters, unless somebody chose their size. */
export const smallScreen = matchMedia("(max-width: 768px), (pointer: coarse) and (max-height: 500px)");
let size = chosenSize(), lineOverride: boolean | undefined;
/** What somebody could choose to keep of the old lines. */
const HISTORY_MB = [2, 5, 10, 20, 50];
const MODE_KEY = "ovis:terminal-display-mode", SIDEWAYS_KEY = "ovis:mirror-wrap", LINE_KEY = "ovis:next-terminal-input";
const lineMode = (): boolean => (all["terminalInputMode"] ?? saved(LINE_KEY)) === "line";
const mode = (): unknown => saved(MODE_KEY) ?? all["terminalDisplayMode"];
const custom = (): unknown => saved("ovis:key-bar-custom-style");
const items = (): readonly KeyBarItem[] => storedKeyBar(saved, recordedKeyBar(all), Array.isArray(all["keyBarItems"]) || Array.isArray(all["keyBarExtras"])).keyBarItems;
const family = (): string | null => font(all["terminalFontFamily"]);
const lineHeight = (): number | null => { const height = saved("ovis:terminal-line-height"), value = within(isKept(height) ? height["value"] : height, 1, 1.6); return value !== null && (isKept(height) || value !== 1.1) ? Math.round(value * 20) / 20 : null; };

export const terminalSettings = {
  /** The font somebody chose, which the PC may have for this device. */
  get ownFont() { return family(); },
  /** What it is drawn with: signs of a prompt first, then the font somebody chose, then ours, which is as wide on every device. */
  get font() { return ['"Ovis Powerline"', '"Symbols Nerd Font Mono"', ...(family() ? [family()!] : []), '"Ovis Mono"', '"Ovis Korean"', "ui-monospace", "Menlo", "Consolas", '"Noto Sans Mono CJK KR"', '"D2Coding"', "monospace", '"Malgun Gothic"'].join(", "); },
  get size(): number { return size ?? (smallScreen.matches ? 13 : 14); },
  get lineHeight(): number { return lineHeight() ?? (smallScreen.matches ? 1 : 1.1); },
  get wheelSpeed() { return Math.round(within(all["terminalWheelSpeed"], 1, 10) ?? 1); },
  /** null: nobody chose, and only herdr-core brings any. A true in the older key was a choice, a false was none. */
  get pictures() { return chosen("ovis:terminal-pictures", saved("ovis:terminal-images") === true || null); },
  /** Whether a program may put something on the clipboard. */
  get copies() { return all["paneClipboard"] !== false; },
  get history() { return (HISTORY_MB.find((size) => size === saved("ovis:terminal-scrollback-mb")) ?? 10) * 1_000_000; },
  /**
   * What a terminal larger than this screen does: `fit` gets the size of this screen for everybody, `original` is moved
   * sideways, `wrap` has its lines broken here. A phone makes nobody's terminal small by opening it, and `fit` is no choice
   * there: every save of the old client wrote it.
   */
  get wide() { const given = mode(); return given === "original" || given === "wrap" ? given : !touch ? "fit" : saved(SIDEWAYS_KEY) === false ? "original" : "wrap"; },
  /** What is typed goes into a line of its own first, and to the terminal once it is whole. */
  get line() { return lineOverride ?? lineMode(); },
  /** An answer the screen does not show, as a password, is typed into a field of its own. */
  get hiddenField() { return chosen("ovis:terminal-password-field", touch); },
  /** A tap on the terminal leaves the keyboard down; its button brings it. */
  get keyboardOnRequest() { return chosen("ovis:terminal-keyboard-on-request", false); },
  /** Two taps on the terminal, one right after the other, paste. */
  get tapsPaste() { return chosen("ovis:terminal-double-tap-paste", false); },
  /** Who has herdr's own window beside Ovis gets a terminal back there while it is not used here. */
  get shares() { return all["releasePaneAway"] === true; },
  /** Codex marks and scrolls by itself what the mouse is drawn over. */
  get codexDrag() { return all["codexDrag"] === true; },
  /** With a line to type in, the key bar stands behind a button beside that line. */
  get foldBar() { return chosen("ovis:terminal-fold-key-bar", false); },
  get haptics() { return chosen("ovis:key-bar-haptics", false); },
  /** The key bar's button for files, which it has only where somebody turned it on. */
  get attaches() { return chosen("ovis:terminal-attach-button", false); },
  get bar() { return items(); },
  get floats() { return keyBarFloats(items(), custom() === "lean" ? "lean" : "full"); },
};

/** Keeps what the line's button was last pressed for in the record the old client keeps, where there is one: a part of it would be a choice of all the rest. */
export function keepLine(line: boolean): void {
  lineOverride = line;
  const now = saved("ovis:settings"), mode = line ? "line" : "direct";
  if (typeof now === "object" && now !== null) remember("ovis:settings", JSON.stringify({ ...now, terminalInputMode: mode }));
  else remember(LINE_KEY, JSON.stringify(mode));
}

/** Keeps whether the lines of a wider terminal are broken here, for the old client too. */
export function keepWrap(wraps: boolean): void {
  // as it is now: the old client may have said something since
  const mode = saved(MODE_KEY);
  if (mode === "original" || mode === "wrap") remember(MODE_KEY, JSON.stringify(terminalSettings.wide));
  else remember(SIDEWAYS_KEY, JSON.stringify(wraps));
}

/** Keeps a size made with two fingers where the old client looks for it too. */
export function keepSize(made: number): void {
  size = made;
  const now = saved("ovis:settings");
  remember(SIZE_KEY, JSON.stringify({ value: made, mirrored: sizeOf((now as Record<string, unknown> | null)?.["terminalFontSize"]) }));
}

const NAMES = ["background", "foreground", "cursor", "selectionBackground", "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
/** The themes of themes.css as a terminal has them, in the order of NAMES. A dark one keeps the engine's own sixteen colours, a light one needs some that can be read on it. */
const COLORS: Readonly<Record<string, string>> = {
  "codex dark": "#15171b #e3e7ee #7bb4ff #2a4365",
  "codex light": "#fbfcfd #1d2229 #2f6feb #cddffb #24292f #b82e38 #257044 #8a5700 #225cc0 #7c40b2 #116c76 #555f6e #555f6e #c8343f #2b7c4d #966000 #2868d8 #8b4bc4 #147883 #0f1318",
  "amber dark": "#181613 #d8d0c3 #f0a830 #4a3d26",
  "amber light": "#faf8f3 #2a251f #8c5000 #f0d9ae #2a251f #a82323 #2f6317 #8c5000 #155a72 #8a3f7a #0f6b6f #685e52 #5a5045 #c42b2b #3b741c #9d5a00 #1d6f8c #a24b90 #117676 #16120d",
  "catppuccin dark": "#1e1e2e #cdd6f4 #f5e0dc #3b3d4f",
  "catppuccin light": "#eff1f5 #4c4f69 #dc8a78 #d2d4dc #4c4f69 #ac0c2f #28651b #8a5710 #1750bf #712fc6 #0e6b70 #5c5f77 #64677d #c41545 #2f7620 #905c13 #0b59f4 #8839ef #13737a #4c4f69",
  "charcoal dark": "#171717 #cbc7c0 #cbc7c0 #49443d",
  "charcoal light": "#fafaf9 #242424 #242424 #dedad3 #242424 #b3261e #22743a #8a5300 #0b6e8a #6f42c1 #0f6f74 #5f5b56 #4e4b47 #c92d24 #277d3f #9f6100 #1a7391 #7f52d1 #13767e #111111",
  "tokyo-night dark": "#1a1b26 #c0caf5 #c0caf5 #2d3650",
  "tokyo-night light": "#e1e2e7 #3760bf #3760bf #b6cae7 #3760bf #90001b #405b1f #6c4d1f #004db6 #7847bd #005f4a #41508a #41508a #90001b #405b1f #6c4d1f #004db6 #7847bd #005f4a #3760bf",
};
export function colorsNow(): Colors {
  const { theme = "dark", palette = "codex" } = document.documentElement.dataset;
  if (brought.terminal && palette.startsWith("own-")) return brought.terminal;
  const given = (COLORS[`${palette} ${theme}`] ?? COLORS[`codex ${theme}`]!).split(" ");
  return Object.fromEntries(given.map((color, i) => [NAMES[i], color]));
}
