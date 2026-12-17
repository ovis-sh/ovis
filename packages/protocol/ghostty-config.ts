/**
 * A Ghostty config (https://ghostty.org/docs/config) read the way Ghostty reads it, for Settings → Terminal → Ghostty
 * config: the PC walks the files (apps/host/services/ghostty-config.ts) and the app maps what Ovis has a setting for
 * (apps/web/src/lib/ghosttyConfig.ts).
 *
 * Each line is trimmed; a blank line and a line that starts with `#` are skipped (a `#` later in a line is part of the
 * value, as in `background = #282c34`). The key is what comes before the first `=` and the value what comes after it,
 * both trimmed, and a value in double quotes loses them, nothing more. A key with an empty value goes back to its
 * default, and a later line wins.
 */

export interface GhosttyLine {
  readonly key: string;
  /** null for a line with no `=` */
  readonly value: string | null;
  readonly quoted: boolean;
}

/** Ghostty's own limit for a line; a longer one is not read. */
const MAX_LINE = 4096;

export function parseGhosttyConfig(text: string): GhosttyLine[] {
  const lines: GhosttyLine[] = [];
  for (const raw of text.replace(/^\ufeff/, "").split("\n")) {
    const line = raw.replace(/^[ \t\r]+|[ \t\r]+$/g, "");
    if (line === "" || line.startsWith("#") || line.length > MAX_LINE) continue;
    const at = line.indexOf("=");
    if (at === -1) {
      lines.push({ key: line, value: null, quoted: false });
      continue;
    }
    const value = line.slice(at + 1).replace(/^[ \t]+|[ \t]+$/g, "");
    const quoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"');
    lines.push({ key: line.slice(0, at).replace(/[ \t]+$/, ""), value: quoted ? value.slice(1, -1) : value, quoted });
  }
  return lines;
}

export interface GhosttyColors {
  background?: string;
  foreground?: string;
  selectionBackground?: string;
  /** palette index (0 to 255, in decimal) → the color as written */
  palette: Record<string, string>;
}

/** What a Ghostty config sets of the keys Ovis has a setting for, values as written. */
export interface GhosttyValues {
  /** each `font-family` line in order: Ghostty's fallback list */
  fontFamily: string[];
  fontSize?: string;
  /** `scrollback-limit-bytes`, or `scrollback-limit` as Ghostty before 1.3 called it */
  scrollbackLimit?: string;
  theme?: string;
  colors: GhosttyColors;
  /** every other key the files set, by name, in the order first met: their values never leave the PC */
  others: string[];
}

export interface GhosttyInclude {
  readonly path: string;
  /** a `?` before an unquoted path: a missing file is passed over */
  readonly optional: boolean;
}

export const emptyGhostty = (): GhosttyValues => ({ fontFamily: [], colors: { palette: {} }, others: [] });

type Scalar = "fontSize" | "scrollbackLimit" | "theme";
type Color = "background" | "foreground" | "selectionBackground";
const SCALARS: Record<string, Scalar> = { "font-size": "fontSize", "scrollback-limit": "scrollbackLimit", "scrollback-limit-bytes": "scrollbackLimit", theme: "theme" };
const COLORS: Record<string, Color> = { background: "background", foreground: "foreground", "selection-background": "selectionBackground" };

/** `N=COLOR`, N in decimal or with a 0x, 0o or 0b prefix, 0 to 255; null for anything else. */
function paletteEntry(value: string): [index: string, color: string] | null {
  const at = value.indexOf("=");
  if (at === -1) return null;
  const written = value.slice(0, at).trim().toLowerCase();
  const prefixed = /^0([xob])([0-9a-f]+)$/.exec(written);
  const index = prefixed ? parseInt(prefixed[2]!, { x: 16, o: 8, b: 2 }[prefixed[1] as "x" | "o" | "b"]) : /^\d+$/.test(written) ? Number(written) : NaN;
  const color = value.slice(at + 1).trim();
  return Number.isInteger(index) && index >= 0 && index <= 255 && color !== "" ? [String(index), color] : null;
}

/**
 * One file's lines folded into `into` as Ghostty applies them: a later line wins, `font-family` and `palette` add up,
 * and an empty value clears. Returns the file's `config-file` includes, which Ghostty loads after the whole file. A
 * theme file (`themeFile`) sets neither `theme` nor `config-file`: Ghostty ignores both there.
 */
export function foldGhostty(into: GhosttyValues, lines: readonly GhosttyLine[], themeFile = false): GhosttyInclude[] {
  const includes: GhosttyInclude[] = [];
  const other = (key: string): void => { if (!into.others.includes(key)) into.others.push(key); };
  for (const { key, value, quoted } of lines) {
    const scalar = SCALARS[key];
    const color = COLORS[key];
    if (value === null) other(key);
    else if (key === "font-family") into.fontFamily = value === "" ? [] : [...into.fontFamily, value];
    else if (scalar !== undefined) {
      if (scalar === "theme" && themeFile) continue;
      if (value === "") delete into[scalar];
      else into[scalar] = value;
    } else if (color !== undefined) {
      if (value === "") delete into.colors[color];
      else into.colors[color] = value;
    } else if (key === "palette") {
      if (value === "") into.colors.palette = {};
      const entry = paletteEntry(value);
      if (entry !== null) into.colors.palette[entry[0]] = entry[1];
    } else if (key === "config-file") {
      if (themeFile) continue;
      if (value === "") includes.length = 0;
      else includes.push(!quoted && value.startsWith("?") ? { path: value.slice(1), optional: true } : { path: value, optional: false });
    } else other(key);
  }
  return includes;
}

/** `theme = name` or `theme = light:name,dark:name` (either order, both needed); null for a pair that is not one. */
export function ghosttyThemeNames(value: string): { name: string } | { dark: string; light: string } | null {
  if (!value.includes(":") || value.startsWith("/")) return { name: value };
  const sides: Record<string, string> = {};
  for (const part of value.split(",")) {
    const at = part.indexOf(":");
    const side = part.slice(0, at).trim();
    const name = part.slice(at + 1).trim();
    if (at === -1 || (side !== "dark" && side !== "light") || name === "" || side in sides) return null;
    sides[side] = name;
  }
  return sides["dark"] !== undefined && sides["light"] !== undefined ? { dark: sides["dark"], light: sides["light"] } : null;
}

export interface GhosttyTheme {
  readonly name: string;
  /** the side a `light:…,dark:…` pair named it for; none for a single theme */
  readonly side?: "dark" | "light";
  readonly colors: GhosttyColors;
}

export interface GhosttyUnread {
  readonly kind: "config-file" | "theme";
  /** a file's path, or a theme's name as written */
  readonly path: string;
  readonly reason: "missing" | "unreadable" | "repeated" | "too-many";
}

/** GET /api/ghostty-config[?path=]: the Ghostty config of the PC serving the web UI, only what Ovis can take of it. */
export interface GhosttyConfigRead extends GhosttyValues {
  /** the files read, in the order Ghostty loads them: the config, its includes, then the theme files */
  files: string[];
  unread: GhosttyUnread[];
  themes: GhosttyTheme[];
}
