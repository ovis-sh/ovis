import css from "./own-theme.css?inline";
import { addColors, brought, saved } from "./settings.ts";

addColors(css);

/** One of today's Ovis: what it has worked out of the theme file, for the first picture of its page. */
interface Row { id?: unknown; mode?: unknown; vars?: Record<string, string>; terminal?: Record<string, string> }
/** What own-theme.css takes from it. One that lacks any of these is not drawn at all, as there. */
const NAMES = ["", "-panel", "-elevated", "-hover", "-input"].map((part) => `bg${part}`).concat("border border-strong text text-dim text-strong accent accent-tint primary primary-text notice scrim shadow-card shadow-drawer".split(" "),
  ["working", "blocked", "done"].flatMap((status) => [`status-${status}`, `status-${status}-tint`]), ["function", "keyword", "string", "number", "type", "variable", "meta"].map((sign) => `syntax-${sign}`));
/** A colour or a shadow, and nothing that fetches. */
const SAFE = /^(?!.*url)[#a-z0-9(),.\s-]{1,120}$/is, COLOR = /^#(?:[\da-f]{3,4}){1,2}$/i;

/** Draws the page in the colours of the theme `id`, which somebody chose for `side`. One made for the other side alone stays as it is. */
export function draw(side: "dark" | "light", id: string): void {
  const row = (saved("ovis:custom-theme-rows") as Record<string, Row> | null)?.[side], { dataset, style } = document.documentElement;
  if (row?.id !== `custom:${id}` || (row.mode !== "dark" && row.mode !== "light") || !CSS.supports("color", "color-mix(in srgb, #000 50%, #fff)")) return;
  const { vars = {}, terminal = {} } = row, { bg = "" } = vars;
  if (!NAMES.every((name) => SAFE.test(vars[name] ?? "")) || !terminal["background"] || !terminal["foreground"] || !Object.values(terminal).every((color) => COLOR.test(color))) return;
  for (const name of [...NAMES, "bubble-bg"]) if (SAFE.test(vars[name] ?? "")) style.setProperty(`--own-${name}`, vars[name]!.replace("var(--border)", "var(--own-border)")); else style.removeProperty(`--own-${name}`);
  // worked out here, for a browser's own bars take no mixture
  if (/^#[\da-f]{6}$/i.test(bg)) style.setProperty("--own-chrome", bg.replace(/[\da-f]{2}/gi, (part) => Math.round(parseInt(part, 16) * .82).toString(16).padStart(2, "0"))); else style.removeProperty("--own-chrome");
  brought.terminal = terminal;
  Object.assign(dataset, { theme: row.mode, palette: `own-${side}` });
}
