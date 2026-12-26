import { HOME, screenAt } from "./way.ts";

/** The screen this one was opened from, kept with its place in the browser's history: to go there is to go back, so that a phone's own back leads out and not through the list again. */
export const cameFrom = (): string | undefined => place().from;
/** `over`: how many things lie over the screen. `under`: which screen the settings lie over, and `deep` how many places back that is. */
const place = (): { from?: string; over?: number; under?: string; deep?: number } => (history.state ?? {}) as object;

/** The settings lie over a screen, which stays as it is. */
const SETTINGS = `${HOME}/settings`, areSettings = (screen: string): boolean => `${screen}/`.startsWith(`${SETTINGS}/`);
/** What has come under them since they were opened over `over`, as the pane beside one that ended. */
let since: { over: string | undefined; is: string } | undefined;
/** Where they lead that are on their way out. */
let closes: string | undefined;
/** What had the keyboard when they were opened. */
export let opener: Element | null = null;
export const isSet = (): boolean => areSettings(screenAt(location.href));
/** The screen that is drawn: the one of the address, or the one under the settings. Whoever opened them by their address has the list there. */
export function drawn(): string {
  const { under } = place();
  return !isSet() ? screenAt(location.href) : since && since.over === under ? since.is : under ?? `${HOME}/`;
}
/** They lead back to what they lie over, past their own places in the history. */
export function closeSettings(): void {
  if (leaving || !isSet()) return;
  closes = drawn();
  const places = (place().deep ?? 0) + overlays();
  if (places) back(places, () => {}); else dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
}
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
/** It leads only from what lay over the screen to the screen. */
let uncovering = false;
/** Another page is on its way in place of these screens. */
let ending = false;
let changed = (): void => {};
/** The step that is on its way. */
let step: object | undefined;
// whoever draws the screens may come later than the first of these
addEventListener("popstate", () => {
  step = undefined;
  if (!leaving) alone = false;
  leaving = uncovering = false;
  if (closes || !isSet()) {
    const here = screenAt(location.href), to = closes ?? (since?.over === here ? since.is : here);
    closes = since = undefined;
    if (to !== here) history.replaceState(history.state, "", to);
  }
  changed();
});

/** How many things lie over the screen that a phone's back closes first (`useBack`). */
export const overlays = (): number => place().over ?? 0;

/** So long a step takes at most where the browser does not say what became of it, as in the old client. */
const STEP_MS = 1_000;
/**
 * So many of these screens' own places back. The pages that somebody followed in the box of a web page have places in the same
 * history: where the browser can, it passes them by, and else the first step goes back in that box and nobody here hears of it.
 * Then `other` leads there, and all go on as after a step.
 */
function back(places: number, other: () => void): void {
  leaving = true;
  const mine = step = {}, miss = (): void => {
    if (step !== mine) return;
    other();
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  };
  const { navigation } = window as { navigation?: { currentEntry: { index: number } | null; entries(): { key: string }[]; traverseTo(key: string): Record<"committed" | "finished", Promise<unknown>> } };
  const to = navigation?.currentEntry && navigation.entries()[navigation.currentEntry.index - places];
  if (to) {
    const { committed, finished } = navigation!.traverseTo(to.key);
    committed.catch(miss);
    finished.catch(() => {});
  } else {
    history.go(-places);
    setTimeout(miss, STEP_MS);
  }
}

export const isLeaving = (): boolean => leaving || ending;
/** Takes so many of them out of the history. */
export function uncover(places: number): void {
  uncovering = true;
  back(places, () => { history.replaceState({ ...history.state, over: overlays() - places }, ""); });
}

/** Leaves these screens for another page. That takes the place of what lies over the screen: to give it back first would call the page off. */
export function exit(href: string, replace = overlays() > 0): void {
  ending = true;
  setTimeout(() => { ending = false; }, 1_000);
  if (replace) location.replace(href); else location.assign(href);
}

/** Whether the screen shown came by itself, to somebody who may type elsewhere: it takes no keyboard. */
export const cameAlone = (): boolean => alone;
let alone = false;
/** When somebody was led on together with their keyboard, whose next keys may be meant for where they were. */
export const led = { at: -Infinity };

/** Goes to a screen; with `replace` it is another face of the same place. `byItself`: nobody asked for it. */
export function go(href: string, replace = false, byItself = false): void {
  const screen = screenAt(href), here = screenAt(location.href), set = isSet(), opens = areSettings(screen), { under, deep = 0 } = place();
  if ((leaving && !uncovering) || screen === here) return;
  if (set && !opens && !uncovering) {
    const is = drawn();
    // what lies under the settings leads on by itself, and they stay
    if (replace && screen !== is) { alone = true; since = { over: under, is: screen }; changed(); }
    if (!replace && screen === is) closeSettings();
    if (replace || screen === is) return;
  }
  // what lies over this screen goes first, and its places in the history with it
  if (!leaving && overlays()) uncover(overlays());
  if (uncovering) return addEventListener("popstate", () => go(href, replace, byItself), { once: true });
  alone = byItself;
  if (opens && !set) { since = undefined; opener = document.activeElement; }
  const next = { from: here, ...opens && { under: set ? under : here, deep: set ? deep + 1 : 1 } };
  if (screen === cameFrom()) return back(1, () => { history.pushState(next, "", href); });
  if (replace) history.replaceState(history.state, "", href); else history.pushState(next, "", href);
  changed();
}

/** The addresses of the PCs that somebody removes here, until the list is told that they are gone: whoever looks at one leaves it then. */
export const removed = new Set<string>();

/** A link to a screen is a plain `<a href={`${HOME}/…`}>`: it changes the address and not the page. `data-replace` replaces it. Whoever is quick presses one before the screens listen (`onNavigate`). */
addEventListener("click", (event: MouseEvent) => {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]"), leadsOut = !link?.getAttribute("href")!.startsWith(`${HOME}/`);
  if (!link || (leadsOut && (!overlays() || !link.matches("[href^='/']:not([target], [download])"))) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (leadsOut) exit(link.href); else go(link.href, link.dataset["replace"] !== undefined);
});
/** Tells of each new address, for whoever draws the screens. */
export function onNavigate(tell: () => void): () => void {
  changed = tell;
  return () => { changed = () => {}; };
}
