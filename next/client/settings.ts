import type { Pc } from "../protocol/v1.ts";
import { ONE_SIDED } from "./one-sided.ts";
import { recall, remember } from "./remember.ts";
import { PAGE } from "./way.ts";

/**
 * The settings a person made in the old client, read where it keeps them. Nothing is written but whether alerts are on,
 * which PCs are hidden, and how the PC says a page is to look (`take`): the window for the others is still being designed.
 * What is missing or broken there is the old client's default.
 */
export function saved(key: string): unknown {
  try { return JSON.parse(recall(key) ?? "null"); } catch { return null; }
}

const record = saved("ovis:settings");
export const fields = (kept: unknown): Record<string, unknown> => typeof kept === "object" && kept !== null ? kept as Record<string, unknown> : {};
export const all = fields(record);
const oneOf = <T extends string>(name: string, words: readonly T[]): T | null => words.find((word) => word === all[name]) ?? null;
const sized = (name: string, least: number, most: number): number | null => Number.isFinite(all[name]) ? Math.min(most, Math.max(least, Math.round(all[name] as number))) : null;
/** What the sizes somebody chose are measured against: the old client's body text, which was smaller where it was "compact". */
const small = all["density"] === "compact", body = small ? 13 : 14, ui = sized("uiFontSize", 9, 20) ?? body;
/** One the browser cannot read would take the fonts behind it along. */
const font = (name: unknown): string | null => typeof name === "string" && name !== "" && CSS.supports("font-family", name) ? name : null;
/** What the old client writes down with whatever else somebody changes, in English: no choice of theirs. */
const REPLIES = '["continue","yes","no","commit and push","retry"]';
// a key of its own: `true` in the record was the old default, and only `false` was somebody's choice
const enter = saved("ovis:enter-sends");

const heard = fields(saved("ovis:alert-filters"));
const own = all["shortcutOverrides"];
const ids = (key: string): readonly string[] => { const kept = saved(key); return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : []; };

export const touch = matchMedia("(pointer: coarse)").matches, chat = sized("chatFontSize", 9, 24);

/** What somebody wants to be told of: of what an agent asks, may do or stopped on, and of finished work, all of it or what took long; `workers`: also where another agent gave the work and hears of it. */
export const alertsOf = {
  question: all["alertInput"] !== false,
  permission: (heard["permission"] ?? all["alertInput"]) !== false,
  error: heard["error"] !== false,
  workers: heard["workers"] === true,
  done: oneOf("alertDone", ["off", "long", "always"]) ?? "long",
};

export const settings = {
  // the oldest records name a palette and no theme: Ovis was dark then
  get theme() { return oneOf("theme", ["dark", "light"]) ?? ("palette" in all && !("theme" in all || "darkTheme" in all || "lightTheme" in all) ? "dark" : null); },
  /** As it is kept: a page has its words for good, and is begun anew for others only where the next one will find them. */
  get language() { const kept = fields(saved("ovis:settings"))["language"]; return ["en", "ko", "ja", "zh"].find((one) => one === kept) ?? null; },
  /** What is left of the accounts is shown on this device, where nobody said it for all of them. */
  usage: all["showUsage"] === true,
  pcLoad: saved("ovis:pc-load") !== false,
  /** What a pane shows that was not looked at yet; null as the device is. */
  opensWith: oneOf("defaultView", ["chat", "terminal"]),
  /** The PCs by their ids, `local` the one the page came from: in the order somebody put them in, and those they do not want to see here. */
  pcOrder: ids(`ovis:pc-order${PAGE === null ? "" : `:${PAGE}`}`), hiddenPcs: ids("ovis:hidden-pcs"),
  /** The PCs somebody wants to hear nothing of on this device, each by what it is by itself or, where that was not known, by its name. */
  silentPcs: Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((pc): pc is string => typeof pc === "string") : [],
  enterSends: typeof enter === "boolean" ? enter : all["enterSends"] === false ? false : !touch,
  longPaste: saved("ovis:composer-attach-long-paste") !== false,
  /** Texts one tap sends. Shown to everybody: the record's `false` is the old default, no choice to respect. */
  get quickReplies() {
    const replies = all["quickReplies"];
    return Array.isArray(replies) && JSON.stringify(replies) !== REPLIES ? replies.filter((text): text is string => typeof text === "string" && text.trim() !== "") : null;
  },
  /** What the models thought is shown among their work, and opened at once. */
  get thinking() { return all["showThinking"] === true; },
  thoughtsOpen: saved("ovis:expand-thinking") === true,
  /** The pages that Claude put on the web are listed at the message box. */
  artifacts: saved("ovis:composer-artifacts") === true,
  /** The same while the page is open; null where the alerts are off, which another window may have done. */
  get alerts() { return alertsOff() ? null : alertsOf; },
  /** An open page sounds for the same, also while nobody looks at it. */
  sound: all["alertSound"] === true,
  /** The keys somebody chose for themselves, by the old client's names; null where they want none. */
  keys: Object.fromEntries(Object.entries(typeof own === "object" && own !== null ? own : {}).filter((key): key is [string, string | null] => key[1] === null || typeof key[1] === "string")) as Readonly<Record<string, string | null | undefined>>,
  /** How much larger than usual the words of the app are, and those of a chat, which follow them where nothing was chosen. */
  uiScale: ui / 14,
  chatScale: (chat ?? ui) / body * (small && !touch && !matchMedia("(max-width: 768px)").matches ? 14 / 15 : 1),
  /** The smaller words of a chat follow its size where one was chosen. */
  chatUi: chat === null ? null : chat / 14,
  uiFont: font(saved("ovis:ui-font")),
  chatFont: font(all["chatFontFamily"]),
  chatWidth: oneOf("chatWidth", ["narrow", "wide", "full"]),
};

/** Whether somebody turned the alerts of this device off, in either client and in whichever window. */
export const alertsOff = (): boolean => fields(saved("ovis:settings"))["alertsOn"] === false;

/** For both clients. A record without its two themes is one from before there were any: it gets those it stood for, or a theme alone would change them. */
function change(news: Record<string, unknown>): void {
  const kept = fields(saved("ovis:settings")), { theme } = settings;
  remember("ovis:settings", JSON.stringify({ ..."darkTheme" in kept || "lightTheme" in kept ? {} : { ...theme && { theme }, darkTheme: chosen("dark"), lightTheme: chosen("light") }, ...kept, ...news }));
}
export function setAlerts(on: boolean): void { if (on === alertsOff()) change({ alertsOn: on }); }

/** What a page looks like, of the settings somebody has for all their devices. */
const LOOKS = ["theme", "darkTheme", "lightTheme", "language", "showThinking", "quickReplies"];
let taken: Pc["settings"];
/**
 * What the PC of this page says was chosen holds, as in the old client, and is kept where that keeps it: the next page looks
 * so from its first frame, and this one at once but for the language.
 */
export function take(told: Pc["settings"]): void {
  if (!told || told === taken) return;
  taken = told;
  const newTo = (kept: Record<string, unknown>, among = LOOKS, from: Record<string, unknown> = told): Record<string, unknown> => Object.fromEntries(among.flatMap((name) => name in from && JSON.stringify(from[name]) !== JSON.stringify(kept[name]) ? [[name, from[name]]] : []));
  const put = (key: string, news: (kept: Record<string, unknown>) => Record<string, unknown>): void => { const kept = fields(saved(key)), others = news(kept); if (Object.keys(others).length > 0) remember(key, JSON.stringify({ ...kept, ...others })); };
  // the old client has its themes beside its settings too, and goes by them first
  put("ovis:themes", (kept) => newTo(kept, Object.keys(kept)));
  // of the themes somebody brought along, one that only the old client can still fetch and work out the colours of is left to it
  put("ovis:custom-themes", (kept) => {
    const themes: unknown[] = Array.isArray(kept["themes"]) ? kept["themes"] : [];
    return Object.fromEntries(Object.entries(newTo(kept, ["dark", "light"], fields(told["customThemes"]))).filter(([mode, id]) => id === null ? kept[mode] : themes.some((theme) => fields(theme)["id"] === id)));
  });
  const news = newTo(fields(saved("ovis:settings")));
  if (Object.keys(news).length > 0) change(news);
  // another window may have kept it before this one shows it
  Object.assign(all, newTo(all));
  void paint();
}

const told = new Set<() => void>();
/** Hears when other PCs are hidden than before, for as long as the page is open. */
export const onHidden = (changed: () => void): void => { told.add(changed); };
const hidden = (now: readonly string[]): void => { settings.hiddenPcs = now; for (const tell of told) tell(); };
// another tab did it or the old client, where a PC is shown again: a page that was put away meanwhile hears of that only as it comes back
for (const event of ["storage", "pageshow"]) addEventListener(event, () => { const now = ids("ovis:hidden-pcs"); if (now.join() !== settings.hiddenPcs.join()) hidden(now); });
/** Hides the PC `id` as well from the list on this device, as the old client's settings do. `shown` are those the list has now. Any other that is kept is one only the old client lists. */
export function hidePc(id: string, shown: readonly string[]): void {
  const now = [...ids("ovis:hidden-pcs").filter((one) => !shown.includes(one)), id];
  remember("ovis:hidden-pcs", JSON.stringify(now));
  hidden(now);
}

/** The pane of the PC `id` that somebody had open last in the old client, on this device. */
export function lastOpen(id: string): string | undefined {
  const kept = saved("ovis:last-viewed-pane");
  return Array.isArray(kept) ? kept.find((entry): entry is [string, string] => Array.isArray(entry) && entry[0] === `pc:${id}:${id}` && typeof entry[1] === "string")?.[1] : undefined;
}

/**
 * The theme somebody chose for light or for dark; one this client has no colours for is Codex. A record from before
 * there was one for each has its palette, and Amber where it names none.
 */
function chosen(mode: "dark" | "light"): string {
  const own = mode === "dark" ? "Dark" : "Light", themes = saved("ovis:themes") as Record<string, unknown> | null;
  const name = themes?.[`${mode}Theme`] ?? all[`${mode}Theme`] ?? (all["theme"] === mode ? undefined : all[`palette${own}`]) ?? all["palette"] ?? (saved("ovis:settings") === null ? "codex" : "amber");
  return typeof name === "string" ? name : "codex";
}

/** The first of them that is there draws all Chinese characters, whose shapes differ: so the one of the language comes first. */
function noto(): string {
  const language = settings.language ?? navigator.language.slice(0, 2), regions = language === "ko" ? "KR JP SC TC" : language === "zh" ? "SC TC JP KR" : "JP KR SC TC";
  return ['"Noto Sans"', ...regions.split(" ").flatMap((region) => [`"Noto Sans ${region}"`, `"Noto Sans CJK ${region}"`]), "sans-serif"].join(", ");
}

/** The terminal's colours of a theme somebody brought along, once the page is drawn in it (own-theme.ts). */
export const brought: { terminal?: Readonly<Record<string, string>> } = {};

/** Both halves of a pair have one name in palettes.css. */
const paletteOf = (theme: string): string => theme.replace(/-(?:latte|day)$/, "");

let dark: MediaQueryList;
/** Which picture of the page is the last: one that comes late does not take the place of a later one. */
let picture = 0;
/** Light or dark, as chosen or as the device is, and the colours chosen. Over once the page has them. */
async function paint(): Promise<void> {
  const mine = ++picture, mode = settings.theme ?? (dark.matches ? "dark" : "light"), name = chosen(mode), palette = paletteOf(name);
  const own = (saved("ovis:custom-themes") as Record<string, unknown> | null)?.[mode], theme = ONE_SIDED[name] ?? mode, { dataset } = document.documentElement;
  // a phone's own bars, or that of the installed app's window, take the colour of the header beside them, and their signs what stands out on it
  const bars = (): void => { document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim()); };
  // the style that every page has knows Codex alone: a page that opens has at least its right side, and an open one turns once it has all of the other
  const plain = (): void => { Object.assign(dataset, { theme, palette: "codex" }); bars(); };
  if (mine === 1) plain();
  try {
    if (palette !== "codex") await import("./palettes.css");
    // a theme file somebody brought along
    const brings = typeof own === "string" ? await import("./own-theme.ts") : null;
    if (mine !== picture) return;
    Object.assign(dataset, { theme, palette });
    brings?.draw(mode, String(own));
    bars();
  } catch (error) {
    if (mine !== picture) return;
    plain();
    console.warn(error);
    setTimeout(() => { if (mine === picture) void paint(); }, 10_000);
  }
}

/** Light or dark, the colours, and the sizes and fonts chosen. Over once the page has its colours. */
export function followTheme(): Promise<void> {
  // no sooner, as only from here on somebody says it where it goes wrong
  dark = matchMedia("(prefers-color-scheme: dark)");
  // the colours of the other side are here before the device turns to it
  if (!settings.theme && (["dark", "light"] as const).some((mode) => paletteOf(chosen(mode)) !== "codex")) import("./palettes.css").catch(() => {});
  dark.addEventListener?.("change", () => void paint());
  const drawn = paint(), { uiFont, chatFont } = settings, { style, dataset } = document.documentElement;
  // ours draw the letters that a chosen font has not
  const withOurs = (font: string): string => `${font}, ${getComputedStyle(document.body).fontFamily}`;
  if (settings.uiScale !== 1) style.setProperty("--ui", String(settings.uiScale));
  if (settings.chatScale !== 1) style.setProperty("--chat", String(settings.chatScale));
  if (settings.chatUi !== null) style.setProperty("--chat-ui", String(settings.chatUi));
  if (settings.chatWidth) dataset["chat"] = settings.chatWidth;
  if (uiFont) style.setProperty("--font-ui", uiFont === "system-ui" ? "system-ui, sans-serif" : uiFont === '"Noto Sans"' ? noto() : withOurs(uiFont));
  if (chatFont) style.setProperty("--font-chat", withOurs(chatFont));
  return drawn;
}
