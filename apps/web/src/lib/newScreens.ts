/**
 * The way from these screens to the new ones (next/client), on a page that a PC serves. That PC says in its
 * page whether it opens the new ones first (next/protocol/first.ts); where it does not, nothing here does anything.
 * In the hosted shell and the phone apps nextShell.ts leads there, for each PC that has them; the way back, and that of
 * whoever came for something only today's have, are the same.
 */
import { arrival } from "../../../../next/protocol/arrival.ts";
import { inNativeApp } from "../../../../next/bridge/lib/nativeApp.ts";
import { SHOWN } from "../../../../next/bridge/lib/nextKept.ts";
import { goTo, inBuild, NEW_PAGE, newHere, nextAddress, nextHome } from "../../../../next/bridge/lib/nextShell.ts";

/** As the new screens name them (next/protocol/first.ts). */
export const NAMES = { FIRST: "ovis-new-first", VISIT: "ovis:next-stay", TODAY: "today" } as const;
const { FIRST, VISIT, TODAY } = NAMES;

const served = (): boolean => document.querySelector(`meta[name="${FIRST}"]`) !== null;
export const newFirst = (): boolean => served() || newHere() !== null;
/** The new screen that shows what this page does, or their list. */
function there(): string {
  const id = newHere();
  return id === null ? newAddress(location) ?? "/" : nextAddress(location.href, () => true) ?? `${nextHome(id)}/`;
}
const kept = (storage: () => Storage, key: string): string | null => { try { return storage().getItem(key); } catch { return null; } };
const keep = (storage: () => Storage, key: string, value: string | null): void => {
  try { if (value === null) storage().removeItem(key); else storage().setItem(key, value); } catch { /* until the page is closed */ }
};
const device = (): Storage => localStorage, tab = (): Storage => sessionStorage;
/** The new screens are the ones that open on this device, and today's are there for what only they have. */
export const opensNew = (): boolean => newFirst();
/** What this page was opened for from the new screens: the one of them to go back to, or that it is to stay here. A browser that keeps nothing has it on the page, which each load is told anew. */
const visit = (): string | null => kept(tab, VISIT) ?? document.documentElement.dataset["visit"] ?? null;
function setVisit(to: string | null): void {
  keep(tab, VISIT, to);
  if (to === null) delete document.documentElement.dataset["visit"]; else document.documentElement.dataset["visit"] = to;
}

/** A PC that this browser reaches by itself, by its account or a pairing: whether the new screens had it in their list the last time (next/shown.ts). */
const has = (server: string): boolean => kept(device, SHOWN)?.includes(`"server_id":"${server}"`) === true;

/** Where the new screens show what today's address does; null where only these can. */
export function newAddress({ pathname, search, hash }: Pick<URL, "pathname" | "search" | "hash">, listed = has): string | null {
  // what follows a # is a token to unlock with, a PC to pair with or a sign-in
  if (!/^\/(?:index\.html)?$/.test(pathname) || hash.length > 1 || new URLSearchParams(search).get("pair")) return null;
  return arrival(search, { listed, drafted: (machine) => kept(tab, `ovis:new-session-draft:\n${machine}\nworkspace`) !== null, inApp: inNativeApp() });
}

/** Goes on to the new screens, unless these are wanted on this device, in this window or for this address. True once it is on its way. */
export function goOn(): boolean {
  // the shell has its own (openNext)
  if (inBuild()) return false;
  const want = new URLSearchParams(location.search), wanted = want.get(TODAY);
  if (wanted !== null) {
    setVisit(wanted || "1");
    want.delete(TODAY);
    const rest = want.toString();
    history.replaceState(history.state, "", `${location.pathname}${rest && `?${rest}`}${location.hash}`);
  }
  if (!served() || visit() !== null) return false;
  const next = newAddress(location);
  if (next === null) return false;
  // nobody changed over by a press, which is what is counted (next/bridge/lib/otherClient.ts)
  keep(tab, "ovis:client", null);
  location.replace(next);
  return true;
}

/** The new screen that somebody came from for something, and goes back to when that is done. In the shell its page may be that of another PC. */
function cameFrom(): string | null {
  if (served()) { const to = visit(); return to?.startsWith("/") ? to : null; }
  const to = inBuild() ? visit() : null;
  return to !== null && NEW_PAGE.test(to) ? to : null;
}
export const visiting = (): boolean => cameFrom() !== null;
/** Somebody who came for something goes on here with something else. */
export function stayHere(): void { if (visiting()) setVisit("1"); }
/** A pane on the new screens, as the visit is kept. */
function visitTo(want: Record<string, string>): string | null {
  const search = `?${new URLSearchParams(want).toString()}`;
  return (served() ? newAddress({ pathname: "/", search, hash: "" }) : nextAddress(location.origin + location.pathname + search, () => true)) ?? null;
}
/** What they came for goes on in this pane, as a sign-in does: its terminal is where they go back to. False where nobody came from there. */
export function leadTo(machine: string, pane: string): boolean {
  if (!visiting()) return false;
  const to = visitTo({ machine, pane, view: "terminal" });
  if (to) setVisit(to);
  return Boolean(to);
}
/** The guide of the first run was opened from what this page was opened for: its end is the end of that. */
let guides = false;
export function toGuide(): void { guides = visiting(); }

/** What this page was opened for is done: back to the new screens, to the one it was opened from. Where somebody chose today's, only whoever came from a new one. */
export function endVisit(leave = (to: string): void => { goTo(to, true); }, target?: string | null): void {
  const from = cameFrom();
  if (from === null && !opensNew()) return;
  const to = from ?? target ?? there();
  setVisit(null);
  // as in `goOn`
  keep(tab, "ovis:client", null);
  leave(to);
}

/**
 * Somebody came here for the setup guide, which is over, or saw no need to
 * open: back to the new screens, to where it began, or to the `pane` it made; null for the one that is shown here now.
 * Not where a link was opened in this window since.
 */
export function guided(pane?: string | null, leave?: (to: string) => void): void {
  if (!visiting() || holds && !guides || opened?.searchParams.has("pane")) return;
  guides = false;
  if (pane !== undefined) setVisit(pane && visitTo({ machine: "local", pane }));
  endVisit(leave);
}

const opened = "location" in globalThis ? new URL(location.href) : null;
/** Whether this page was opened to let a device in, or had to do that first. */
let lets = opened?.hash.startsWith("#auth=") === true;
if (opened !== null) { opened.searchParams.delete("pair"); if (lets) opened.hash = ""; }
// an alert was tapped while this page stands: its worker names a new screen for it (next/client/sw.js)
if (opened !== null) navigator.serviceWorker?.addEventListener("message", ({ data }: MessageEvent<{ open?: unknown } | null>) => { if (served() && typeof data?.open === "string") location.assign(data.open); });
// Back from the new screens may show this page as it was left: its boxes have words then that were sent or changed there
if (opened !== null) window.addEventListener("pageshow", ({ persisted }) => { if (persisted && newFirst()) location.reload(); });
// Pairing and sign-in can finish after the earlier client has rewritten the address. Keep the original destination,
// without the code or token. An explicit visit to "Other settings" stays there until somebody closes it.
const destination = opened && newAddress(opened);
const holds = opened !== null && (destination === null || (opened.searchParams.has("settings") && visiting()));
/** This page was opened to pair, and has: back to the new screens, unless it was opened for something else as well. */
export function paired(): void { if (!holds && (visit() === null || visiting())) endVisit(undefined, destination); }
/** Called with every word of whether this device is let in, and whether that word is the PC's (`confirmed`): once it is, that was all this page was for. */
export function heardLocked(locked: boolean | null, confirmed: boolean): void {
  if (locked) lets = true;
  else if (locked === false && confirmed && lets) { lets = false; paired(); }
}
