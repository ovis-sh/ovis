/** The screen this one was opened from: to go there is to go back, so that a phone's own back leads out and not through the list again. */
let before: string | null = null;
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
let changed = (): void => {};

/** Goes to a screen; with `replace` it is another face of the same place. */
export function go(href: string, replace = false): void {
  const { pathname } = new URL(href, location.href);
  if (pathname === location.pathname) return;
  if (leaving) return;
  if (pathname === before) {
    leaving = true;
    return history.back();
  }
  if (!replace) before = location.pathname;
  history[replace ? "replaceState" : "pushState"](null, "", href);
  changed();
}

/** A link to a screen is a plain `<a href="/next/…">`: it changes the address and not the page. `data-replace` replaces it. */
export function onNavigate(tell: () => void): () => void {
  changed = tell;
  const follow = (event: MouseEvent): void => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href^='/next/']");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(link.href, link.dataset["replace"] !== undefined);
  };
  const moved = (): void => { before = null; leaving = false; tell(); };
  document.addEventListener("click", follow);
  window.addEventListener("popstate", moved);
  return () => { document.removeEventListener("click", follow); window.removeEventListener("popstate", moved); };
}
