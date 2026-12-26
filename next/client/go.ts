import { HOME, screenAt } from "./way.ts";

/** The screen this one was opened from, kept with its place in the browser's history: to go there is to go back, so that a phone's own back leads out and not through the list again. */
export const cameFrom = (): string | undefined => (history.state as { from?: string } | null)?.from;
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
/** It leads only from what lay over the screen to the screen. */
let uncovering = false;
/** Another page is on its way in place of these screens. */
let ending = false;
let changed = (): void => {};
/** The step that is on its way. */
let step: object | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Synthetic popstate dispatched by `miss()` so the capture handler knows it is count #1. */
let missed: Event | undefined;
/** Destination already reached by `miss()`; a real popstate arriving late at this same place must not count twice. */
let late: { screen: string; over: number } | undefined;
// whoever draws the screens may come later than the first of these; capture runs before back.ts and queued listeners
addEventListener("popstate", (event) => {
  if (event === missed) {
    missed = undefined;
  } else if (late && screenAt(location.href) === late.screen && overlays() === late.over) {
    late = undefined;
    event.stopImmediatePropagation();
    return;
  } else {
    late = undefined;
  }
  clearTimeout(timer);
  step = undefined;
  if (!leaving) alone = false;
  leaving = uncovering = false;
  changed();
}, true);

/** How many things lie over the screen that a phone's back closes first (`useBack`). */
export const overlays = (): number => (history.state as { over?: number } | null)?.over ?? 0;

/** So long a step takes at most where the browser does not say what became of it, as in the old client. */
const STEP_MS = 1_000;
/**
 * Where the browser does say it, a step may take longer than that: a phone that wakes, a heavy page. Who gives up sooner goes on
 * to the next screen, and the step still arrives and leads away from it. `SAID_MS` after the step is done, no popstate comes any more.
 */
const TOLD_STEP_MS = 10_000, SAID_MS = 100;
/**
 * So many of these screens' own places back. The pages that somebody followed in the box of a web page have places in the same
 * history: where the browser can, it passes them by, and else the first step goes back in that box and nobody here hears of it.
 * Then `other` leads there, and all go on as after a step.
 */
function back(places: number, other: () => void): void {
  leaving = true;
  late = undefined;
  clearTimeout(timer);
  const mine = step = {}, miss = (mayArrive = true): void => {
    if (step !== mine) return;
    clearTimeout(timer);
    other();
    if (mayArrive) late = { screen: screenAt(location.href), over: overlays() };
    dispatchEvent(missed = new PopStateEvent("popstate", { state: history.state }));
  };
  const { navigation } = window as { navigation?: { currentEntry: { index: number } | null; entries(): { key: string }[]; traverseTo(key: string): Record<"committed" | "finished", Promise<unknown>> } };
  const to = navigation?.currentEntry && navigation.entries()[navigation.currentEntry.index - places];
  timer = setTimeout(miss, to ? TOLD_STEP_MS : STEP_MS);
  if (to) {
    try {
      const { committed, finished } = navigation!.traverseTo(to.key);
      committed.catch(() => miss(false));
      // Safari 27.3 can resolve committed and finished without moving or sending popstate
      finished.then(() => { setTimeout(miss, SAID_MS); }, () => miss(false));
    } catch { miss(false); }
  } else {
    history.go(-places);
  }
}

export const isLeaving = (): boolean => leaving || ending;
/** Pushes a place for an overlay over the current screen. */
export function cover(): void {
  late = undefined;
  history.pushState({ ...history.state, over: overlays() + 1 }, "", location.href);
}
/** Takes so many of them out of the history. */
export function uncover(places: number): void {
  const over = Math.max(0, overlays() - places);
  uncovering = true;
  back(places, () => { history.replaceState({ ...history.state, over }, ""); });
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
  const screen = screenAt(href), here = screenAt(location.href);
  if ((leaving && !uncovering) || screen === here) return;
  // what lies over this screen goes first, and its places in the history with it
  if (!leaving && overlays()) uncover(overlays());
  if (uncovering) return addEventListener("popstate", () => go(href, replace, byItself), { once: true });
  alone = byItself;
  if (screen === cameFrom()) return back(1, () => { if (screenAt(location.href) !== screen) history.pushState({ from: here }, "", href); });
  late = undefined;
  if (replace) history.replaceState(history.state, "", href); else history.pushState({ from: here }, "", href);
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
