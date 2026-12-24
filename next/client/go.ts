import { LAST, recall, remember } from "./remember.ts";
import { HOME, screenAt } from "./way.ts";

/** The screen this one was opened from, kept with its place in the browser's history: to go there is to go back, so that a phone's own back leads out and not through the list again. */
export const cameFrom = (): string | undefined => (history.state as { from?: string } | null)?.from;
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
/** It leads only from what lay over the screen to the screen. */
let uncovering = false;
let changed = (): void => {};

/** How many things lie over the screen that a phone's back closes first (`useBack`). */
export const overlays = (): number => (history.state as { over?: number } | null)?.over ?? 0;

export const isLeaving = (): boolean => leaving;
/** Takes so many of them out of the history. */
export function uncover(places: number): void {
  leaving = uncovering = true;
  history.go(-places);
}

/** Whether the screen shown came by itself, to somebody who may type elsewhere: it takes no keyboard. */
export const cameAlone = (): boolean => alone;
let alone = false;

/** Goes to a screen; with `replace` it is another face of the same place. `byItself`: nobody asked for it. */
export function go(href: string, replace = false, byItself = false): void {
  const screen = screenAt(href), here = screenAt(location.href);
  if ((leaving && !uncovering) || screen === here) return;
  // what lies over this screen goes first, and its places in the history with it
  if (!leaving && overlays()) uncover(overlays());
  if (uncovering) return addEventListener("popstate", () => go(href, replace, byItself), { once: true });
  alone = byItself;
  if (screen === cameFrom()) { leaving = true; return history.back(); }
  if (replace) history.replaceState(history.state, "", href); else history.pushState({ from: here }, "", href);
  changed();
}

/** Nobody stays at a screen of the other PC at `address`, which goes from the list, nor comes back to it from the list of a phone. */
export function leave(address: string): void {
  if (recall(LAST)?.startsWith(`${address}/`)) remember(LAST, null);
  if (screenAt(location.href).startsWith(`${HOME}${address}/`)) go(`${HOME}/`, true);
}

/** A link to a screen is a plain `<a href={`${HOME}/…`}>`: it changes the address and not the page. `data-replace` replaces it. */
export function onNavigate(tell: () => void): () => void {
  changed = tell;
  const follow = (event: MouseEvent): void => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>(`a[href^='${HOME}/']`);
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(link.href, link.dataset["replace"] !== undefined);
  };
  const moved = (): void => { if (!leaving) alone = false; leaving = uncovering = false; tell(); };
  document.addEventListener("click", follow);
  window.addEventListener("popstate", moved);
  return () => { document.removeEventListener("click", follow); window.removeEventListener("popstate", moved); };
}
