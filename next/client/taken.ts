import { remember } from "./remember.ts";
import { all, apply, change, fields, notifySettings, paint, pending, said, saved, TOOK } from "./settings.ts";
import { isOutdated } from "./words.ts";

/** What a page looks like, and how its list stands, of the settings somebody has for all their devices. */
const LOOKS = ["theme", "darkTheme", "lightTheme", "language", "showThinking", "showQuickReplies", "quickReplies", "agentNamedGroups", "agentGroupNames", "agentGroupOf"];
const reloaded = performance.getEntriesByType("navigation").some((entry) => (entry as PerformanceNavigationTiming).type === "reload");

type Kept = Record<string, unknown>;
/** Those `among` the settings `from` a PC that are others than what is `kept`. */
const news = (kept: Kept, from: Kept, among = LOOKS): Kept => Object.fromEntries(among.flatMap((name) => !pending.has(name) && name in from && JSON.stringify(from[name]) !== JSON.stringify(kept[name]) ? [[name, from[name]]] : []));
function put(key: string, of: (kept: Kept) => Kept): void {
  const kept = fields(saved(key)), others = of(kept);
  if (Object.keys(others).length > 0) remember(key, JSON.stringify({ ...kept, ...others }));
}

let fetched = "";
/** Fetches the themes of the PC where it goes by one that this device cannot draw: brought along on another one, or drawn here for its other side alone. */
function fetchBrought(told: Kept): void {
  const rows = fields(saved("ovis:custom-theme-rows")), missing = ["dark", "light"].filter((side) => typeof told[side] === "string" && fields(rows[side])["id"] !== `custom:${String(told[side])}`).map((side) => told[side]).join();
  // once for each, whatever comes of it
  if (missing === "" || missing === fetched || pending.has("customThemes")) return;
  fetched = missing;
  void import("./own-themes.ts").then(({ fetchThemes }) => fetchThemes()).catch((error: unknown) => { fetched = ""; console.warn(error); });
}

/**
 * What the PC of this page says was chosen holds, as in the old client, and is kept where that keeps it: the next page looks
 * so from its first frame, and this one at once but for the language.
 */
export function take(told: Kept): void {
  // the old client has its themes beside its settings too, and goes by them first
  put("ovis:themes", (kept) => news(kept, told, Object.keys(kept)));
  // of the themes somebody brought along, one that this device does not have yet is fetched first
  if (!pending.has("customThemes")) put("ovis:custom-themes", (kept) => {
    const themes: unknown[] = Array.isArray(kept["themes"]) ? kept["themes"] : [];
    return Object.fromEntries(Object.entries(news(kept, fields(told["customThemes"]), ["dark", "light"])).filter(([mode, id]) => id === null ? kept[mode] : themes.some((theme) => fields(theme)["id"] === id)));
  });
  const others = news(fields(saved("ovis:settings")), told);
  if (Object.keys(others).length > 0) change(others);
  // another window may have kept it before this one shows it
  Object.assign(all, news(all, told));
  said.byPc = told;
  apply();
  notifySettings();
  dispatchEvent(new Event(TOOK));
  void paint();
  fetchBrought(fields(told["customThemes"]));
  // the page is still new to whoever opened it, and is loaded again once at most. Else the next one has the other language
  if (isOutdated() && performance.now() < 5_000 && !reloaded && navigator.userActivation?.hasBeenActive === false) location.reload();
}
