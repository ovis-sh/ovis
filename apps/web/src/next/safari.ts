import { safariAddress } from "../lib/safariLinks.ts";

/** A new tab, as a link opens it. */
function opens(address: string): void {
  Object.assign(document.createElement("a"), { href: address, target: "_blank", rel: "noopener noreferrer" }).click();
}

/**
 * For the app on an iPhone's home screen: a link to another site opens in Safari, where somebody is signed in, and not in
 * the app's own view, where they are nowhere. The new client has plain links and `window.open`; what it does with a press
 * itself, and a press with a key held, stay as they are.
 */
export function linksToSafari(): void {
  window.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[target=_blank]"), address = link && safariAddress(link.href);
    if (!address || address === link.href || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    opens(address);
  });
  const open = window.open.bind(window);
  window.open = (url, ...how) => {
    const wanted = url === undefined || url === "" ? "" : new URL(url, location.href).href, address = safariAddress(wanted);
    if (address === wanted) return open(url, ...how);
    opens(address);
    return null;
  };
}
