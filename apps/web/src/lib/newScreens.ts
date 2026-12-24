/**
 * The way from these screens to the new ones (next/client, at /next), on a page that a PC serves. That PC says in its
 * page whether it opens the new ones first (next/protocol/first.ts); where it does not, nothing here does anything.
 *
 * Which of the two a device opens is kept on that device and not on the PC: it is a matter of the screen and of the hands
 * in front of it, and whoever goes back to today's on a desk has not asked for that on their phone.
 */
/** As the new screens name them (next/protocol/first.ts). */
export const NAMES = { FIRST: "ovis-new-first", SCREENS: "ovis:screens", VISIT: "ovis:next-stay", TODAY: "today" } as const;
const { FIRST, SCREENS, VISIT, TODAY } = NAMES;

const HOME = "/next";
/** What only these screens have: a file in a tab of its own, a setting, a form that is filled in, a pairing. */
const ONLY_HERE = ["read", "settings", "new", "pair"];

export const newFirst = (): boolean => document.querySelector(`meta[name="${FIRST}"]`) !== null;
const kept = (storage: () => Storage, key: string): string | null => { try { return storage().getItem(key); } catch { return null; } };
const keep = (storage: () => Storage, key: string, value: string | null): void => {
  try { if (value === null) storage().removeItem(key); else storage().setItem(key, value); } catch { /* until the page is closed */ }
};
const device = (): Storage => localStorage, tab = (): Storage => sessionStorage;
const chosen = (): boolean => kept(device, SCREENS) === "today";

/** Where the new screens show what today's address does; null where only these can. */
export function newAddress({ pathname, search, hash }: Pick<URL, "pathname" | "search" | "hash">): string | null {
  const want = new URLSearchParams(search);
  // what follows a # is a token to unlock with, a PC to pair with or a sign-in
  if (!/^\/(?:index\.html)?$/.test(pathname) || hash.length > 1 || ONLY_HERE.some((name) => want.get(name))) return null;
  const machine = want.get("machine") || "local", pane = want.get("pane"), file = want.get("file");
  if (!pane) return file ? null : `${HOME}/`;
  // a PC of the browser's own account is `shell-pc-<id>` here and its id there
  const pc = machine === "local" ? "" : `/pc/${encodeURIComponent(machine.replace(/^shell-pc-/, ""))}`;
  return `${HOME}${pc}/pane/${encodeURIComponent(pane)}${file ? `/file/${encodeURIComponent(file)}` : want.get("view") === "terminal" ? "/terminal" : ""}`;
}

/** Goes on to the new screens, unless these are wanted on this device, in this window or for this address. True once it is on its way. */
export function goOn(): boolean {
  const want = new URLSearchParams(location.search), visit = want.get(TODAY);
  if (visit !== null) {
    keep(tab, VISIT, visit || "1");
    want.delete(TODAY);
    const rest = want.toString();
    history.replaceState(history.state, "", `${location.pathname}${rest && `?${rest}`}${location.hash}`);
  }
  if (!newFirst() || chosen() || kept(tab, VISIT) !== null) return false;
  const next = newAddress(location);
  if (next === null) return false;
  // nobody changed over by a press, which is what is counted (lib/otherClient.ts)
  keep(tab, "ovis:client", null);
  location.replace(next);
  return true;
}

/** Somebody pressed for the new screens: at the pane that is shown, and from now on. */
export function openNew(): void {
  keep(device, SCREENS, null);
  keep(tab, VISIT, null);
  location.assign(newAddress(location) ?? `${HOME}/`);
}

/** What this page was opened for is done: back to the new screens, to the one it was opened from. Nothing where somebody chose today's. */
export function endVisit(): void {
  if (!newFirst() || chosen()) return;
  const from = kept(tab, VISIT);
  keep(tab, VISIT, null);
  location.replace(from?.startsWith("/") ? HOME + from : newAddress(location) ?? `${HOME}/`);
}

/** Whether this page was opened to let a device in, or had to do that first. */
let lets = "location" in globalThis && (location.hash.startsWith("#auth=") || new URLSearchParams(location.search).has("pair"));
/** Called with every word of whether this device is let in: once it is, that was all this page was for. */
export function heardLocked(locked: boolean | null): void {
  if (locked) lets = true;
  else if (locked === false && lets) { lets = false; endVisit(); }
}
