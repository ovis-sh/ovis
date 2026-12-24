import type { Pc } from "../protocol/v1.ts";
import { recall, remember } from "./remember.ts";
import { PAGE } from "./way.ts";

/**
 * The settings a person made in the old client, read where it keeps them. Nothing is written but whether alerts are on,
 * and what was chosen on another device (`take`): the window for them is still being designed. What is missing or broken
 * there is the old client's default.
 */
export function saved(key: string): unknown {
  try { return JSON.parse(recall(key) ?? "null"); } catch { return null; }
}

const record = saved("ovis:settings");
const fields = (kept: unknown): Record<string, unknown> => typeof kept === "object" && kept !== null ? kept as Record<string, unknown> : {};
export const all = fields(record);
const oneOf = <T extends string>(name: string, words: readonly T[]): T | null => words.find((word) => word === all[name]) ?? null;
const sized = (name: string, least: number, most: number): number | null => typeof all[name] === "number" && all[name] >= least ? Math.min(most, all[name]) : null;
/** What the sizes somebody chose are measured against: the old client's body text, which was smaller where it was "compact". */
const small = all["density"] === "compact", body = small ? 13 : 14, ui = sized("uiFontSize", 9, 20) ?? body;
const font = (name: unknown): string | null => typeof name === "string" && name !== "" ? name : null;
const replies = all["quickReplies"];
// a key of its own: `true` in the record was the old default, and only `false` was somebody's choice
const enter = saved("ovis:enter-sends");

const heard = fields(saved("ovis:alert-filters"));
const own = all["shortcutOverrides"];
const ids = (key: string): readonly string[] => { const kept = saved(key); return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : []; };

export const touch = matchMedia("(pointer: coarse)").matches;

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
  theme: oneOf("theme", ["dark", "light"]) ?? ("palette" in all && !("theme" in all || "darkTheme" in all || "lightTheme" in all) ? "dark" : null),
  language: oneOf("language", ["en", "ko", "ja", "zh"]),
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
  longPaste: all["composerAttachLongPaste"] !== false,
  /** Texts one tap sends. Shown to everybody: the record's `false` is the old default, no choice to respect. */
  quickReplies: Array.isArray(replies) ? replies.filter((text): text is string => typeof text === "string" && text.trim() !== "") : null,
  /** What the models thought is shown among their work, and opened at once. */
  thinking: all["showThinking"] === true,
  thoughtsOpen: all["expandThinking"] === true,
  /** The same while the page is open; null where the alerts are off, which another window may have done. */
  get alerts() { return alertsOff() ? null : alertsOf; },
  /** An open page sounds for the same, also while nobody looks at it. */
  sound: all["alertSound"] === true,
  /** The keys somebody chose for themselves, by the old client's names; null where they want none. */
  keys: Object.fromEntries(Object.entries(typeof own === "object" && own !== null ? own : {}).filter((key): key is [string, string | null] => key[1] === null || typeof key[1] === "string")) as Readonly<Record<string, string | null | undefined>>,
  /** How much larger than usual the words of the app are, and those of a chat, which follow them where nothing was chosen. */
  uiScale: ui / 14,
  chatScale: (sized("chatFontSize", 9, 40) ?? ui) / body * (small && !touch ? 14 / 15 : 1),
  uiFont: font(saved("ovis:ui-font")),
  chatFont: font(all["chatFontFamily"]),
  chatWidth: oneOf("chatWidth", ["narrow", "wide", "full"]),
};

type Settings = Pc["settings"];
/** What `all` says of how an agent is started; nothing of what stands nowhere in it. */
function startIn(all: Record<string, unknown>, agent: string): Partial<Record<"permission" | "model" | "effort", string>> {
  const of = (key: string): unknown => { const kept = fields(all[key]); return Object.hasOwn(kept, agent) ? kept[agent] : undefined; };
  // the two that today's client knew first have keys of their own
  const own = agent === "claude" || agent === "codex", { model, effort } = own ? { model: all[`${agent}LaunchModel`], effort: all[`${agent}LaunchEffort`] } : fields(of("agentModels"));
  const permission = own ? all[`${agent}LaunchMode`] : of("agentPermissions");
  return Object.fromEntries(Object.entries({ permission: permission === "default" ? "" : permission, model, effort }).filter(([, word]) => typeof word === "string"));
}
/**
 * How somebody has an agent started: what it may do without asking, its model, and how hard it thinks; "" where they chose
 * nothing. As it is now on this device, which has it from its `own` PC (`take`), whose settings are the ones that open here.
 * What nobody chose in them is as the PC `there` was told, on which the agent runs.
 */
export function startsWith(agent: string, own: Settings, there: Settings): Record<"permission" | "model" | "effort", string> {
  const said = startIn(own ?? {}, agent), here = startIn({ ...own, ...fields(saved("ovis:settings")) }, agent), far = startIn(there ?? {}, agent);
  // an effort is one of its model, and not mixed with another one
  const { model = "", effort = "" } = here.model || here.effort || said.model !== undefined || said.effort !== undefined ? here : far;
  return { permission: here.permission || (said.permission === undefined ? far.permission : "") || "", model, effort };
}

/** Whether somebody turned the alerts of this device off, in either client and in whichever window. */
export const alertsOff = (): boolean => fields(saved("ovis:settings"))["alertsOn"] === false;

/** For both clients. The old one takes a record without a theme for one from before there were any, and paints its own colours then. */
function change(settings: Record<string, unknown>): void {
  const kept = saved("ovis:settings");
  remember("ovis:settings", JSON.stringify({ ...kept === null ? { darkTheme: "codex", lightTheme: "codex" } : fields(kept), ...settings }));
}
export function setAlerts(on: boolean): void { if (on === alertsOff()) change({ alertsOn: on }); }

/** What the PC of this page told last. */
const TOLD = "ovis:next-settings";
/**
 * Takes over what the PC of this page says was chosen for all devices, and keeps it where the old client does. Only what
 * it did not say the last time: where anything else stands here somebody changed it on this device since, and the PC may
 * not have heard of it yet.
 */
export function take(told: Settings): void {
  const before = fields(saved(TOLD)), news = Object.entries(told ?? {}).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name]));
  if (news.length === 0) return;
  change(Object.fromEntries(news));
  remember(TOLD, JSON.stringify(told));
}

/** The pane of the PC `id` that somebody had open last in the old client, on this device. */
export function lastOpen(id: string): string | undefined {
  const kept = saved("ovis:last-viewed-pane");
  return Array.isArray(kept) ? kept.find((entry): entry is [string, string] => Array.isArray(entry) && entry[0] === `pc:${id}:${id}` && typeof entry[1] === "string")?.[1] : undefined;
}

/** The themes that are only dark or only light. Somebody can choose one for the other as well, and then has it as it is. */
const ONE_SIDED: Readonly<Record<string, "dark" | "light">> = { "catppuccin-latte": "light", "tokyo-night": "dark", "tokyo-night-day": "light" };

/**
 * The theme somebody chose for light or for dark; one this client has no colours for is Codex. A record from before
 * there was one for each has its palette, and Amber where it names none.
 */
function chosen(mode: "dark" | "light"): string {
  const own = mode === "dark" ? "Dark" : "Light", themes = saved("ovis:themes") as Record<string, unknown> | null;
  const name = themes?.[`${mode}Theme`] ?? all[`${mode}Theme`] ?? (all["theme"] === mode ? undefined : all[`palette${own}`]) ?? all["palette"] ?? (saved("ovis:settings") === null ? "codex" : "amber");
  return typeof name === "string" ? name : "codex";
}

/** Light or dark, as chosen or as the device is, and the colours, sizes and fonts chosen. */
export function followTheme(): void {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const paint = (): void => {
    const mode = settings.theme ?? (dark.matches ? "dark" : "light"), name = chosen(mode);
    // both halves of a pair have one name here
    Object.assign(document.documentElement.dataset, { theme: ONE_SIDED[name] ?? mode, palette: name.replace(/-(?:latte|day)$/, "") });
    // a phone's own bars take the colour of the header beside them, and their signs what stands out on it
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim());
  };
  dark.addEventListener?.("change", paint);
  paint();
  const { style, dataset } = document.documentElement, { uiFont, chatFont } = settings;
  // ours draw the letters that a chosen font has not
  const withOurs = (font: string): string => `${font}, ${getComputedStyle(document.body).fontFamily}`;
  if (settings.uiScale !== 1) style.setProperty("--ui", String(settings.uiScale));
  if (settings.chatScale !== 1) style.setProperty("--chat", String(settings.chatScale));
  if (settings.chatWidth) dataset["chat"] = settings.chatWidth;
  if (uiFont) style.setProperty("--font-ui", uiFont === "system-ui" ? "system-ui, sans-serif" : withOurs(uiFont));
  if (chatFont) style.setProperty("--font-chat", withOurs(chatFont));
}
