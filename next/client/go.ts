import { HOME } from "./way.ts";

/** The screen this one was opened from, kept with its place in the browser's history: to go there is to go back, so that a phone's own back leads out and not through the list again. */
export const cameFrom = (): string | undefined => (history.state as { from?: string } | null)?.from;
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
let changed = (): void => {};

/** Goes to a screen; with `replace` it is another face of the same place. */
export function go(href: string, replace = false): void {
  const { pathname } = new URL(href, location.href);
  if (leaving || pathname === location.pathname) return;
  if (pathname === cameFrom()) { leaving = true; return history.back(); }
  if (replace) history.replaceState(history.state, "", href); else history.pushState({ from: location.pathname }, "", href);
  changed();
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
  const moved = (): void => { leaving = false; tell(); };
  document.addEventListener("click", follow);
  window.addEventListener("popstate", moved);
  return () => { document.removeEventListener("click", follow); window.removeEventListener("popstate", moved); };
}
