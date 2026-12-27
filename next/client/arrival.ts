import { TODAY } from "../protocol/first.ts";
import { arrival, isEarlier } from "./earlier-link.ts";
import { recall } from "./remember.ts";
import { FORMER, SERVED } from "./way.ts";

const FORMERLY = new RegExp(`^${FORMER}(?=/|$)`);
const kept = (key: string): boolean => { try { return sessionStorage.getItem(key) !== null; } catch { return false; } };
const known = {
  listed: (server: string): boolean => recall("ovis:next-pcs")?.includes(`"server_id":"${server}"`) === true,
  drafted: (machine: string): boolean => kept(`ovis:new-session-draft:\n${machine}\nworkspace`),
  inApp: "Capacitor" in globalThis,
};

/**
 * Where these screens show what stands at `href`: they stood at /next before, and links, bookmarks and alerts of the
 * earlier client name a PC and a pane in their query. null where only that client can show it. What lets a device in stays (key.ts).
 */
export function arrivalOf(href: string): string | null {
  const { pathname, search, hash } = new URL(href, location.href), path = pathname.replace(FORMERLY, "").replace(/^\/+/, "/") || "/";
  if (!/^\/(?:index\.html)?$/.test(path)) return path + search + hash;
  // whoever hands out this page for that has no other one
  if (!isEarlier(search) || new URLSearchParams(search).has(TODAY)) return `/${search}${hash}`;
  const to = arrival(search, known), code = new URLSearchParams(search).get("pair");
  return to === null ? null : `${to}${code === null ? "" : `${to.includes("?") ? "&" : "?"}pair=${encodeURIComponent(code)}`}${hash}`;
}

// a place in the history that somebody goes back to names others as they were called then
const stateNow = (): unknown => history.state && JSON.parse(JSON.stringify(history.state), (_, value: unknown) => typeof value === "string" ? value.replace(FORMERLY, "") : value);

if (SERVED) {
  // Back may lead to a place from before the update, which loads nothing. This is heard before the screens look where they are (go.ts)
  addEventListener("popstate", () => { if (FORMERLY.test(location.pathname)) history.replaceState(stateNow(), "", arrivalOf(location.href) ?? "/"); }, true);
  const to = arrivalOf(location.href);
  if (to !== null) history.replaceState(stateNow(), "", to);
  else {
    const { search, hash } = location;
    location.replace(`/${search}&${TODAY}=1${hash}`);
  }
}
