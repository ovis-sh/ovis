import { FIRST, SCREENS, TODAY } from "../protocol/first.ts";
import { remember } from "./remember.ts";

/**
 * The way from this client to its PCs, and the only one: whatever asks a PC for something goes through here. On a page
 * that a PC has served it is the browser's own. The phone apps and app.ovis.sh carry this client themselves and reach a
 * PC otherwise. They hand theirs in as `ovisWay` before it starts, so a new way is one file there and no change here.
 *
 * A `url` begins at the root of a PC: `/v1/…` is of the one the page belongs to, `/pc/:id/v1/…` of another.
 */
export interface Way {
  /**
   * What the address of every screen of this client begins with, without the slash after it. With a `#` in it the screens
   * stand behind that, which a browser sends to nobody: where somebody else hands out the page, what a PC's panes and
   * files are called is not theirs to read. What is kept on the device is kept by the address of its PC, and not by this.
   */
  readonly home: string;
  /** The app this client stands in, as the counts name its screens (`ios-app`). A browser's page has none, and tells itself what it is. */
  readonly app?: string;
  /** A PC hands out this page: its worker brings the alerts, and a page that a program there serves is under the same name. */
  readonly served: boolean;
  /** As the browser's own. The body is read while it still comes: that of `/v1/events` has no end. An answer 503 says that no PC was reached, and that none has heard of it. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  openSocket: (url: string) => WebSocket;
  /** Where the browser finds a file of a PC, for a picture, a player or a frame, until `signal`. Without it, at its `url`. */
  address?: (url: string, signal: AbortSignal) => Promise<string>;
  /** Puts a file among the downloads of this device. Without it a link to its `url` does. */
  download?: (url: string) => void;
  /** Shows a file in a tab of its own. */
  openAlone: (url: string) => void;
  /** The address of a pane in today's Ovis; without one, of today's list with that PC in it, and without a PC of today's Ovis as it was left. */
  today: (pc?: string, pane?: string, view?: string) => string;
}

const app = (globalThis as { readonly ovisWay?: Way }).ovisWay;
/** The PC that has served this page opens these screens before today's. Today's are then somebody's choice, or opened for a moment for what only those have, and an address of them has to say so. */
export const FIRST_HERE = app === undefined && typeof document !== "undefined" && document.querySelector(`meta[name="${FIRST}"]`) !== null;
const stay = FIRST_HERE ? { [TODAY]: "1" } : {};

const browsers: Way = {
  home: "/next",
  served: true,
  fetch: (url, init) => globalThis.fetch(url, init),
  openSocket: (url) => new WebSocket(location.origin.replace("http", "ws") + url),
  openAlone: (url) => { window.open(url, "_blank", "noopener"); },
  // with the workspace of the pane, today's Ovis has somewhere to go if the pane is closed; without it, it shows nothing
  today: (pc = "", pane, view = "") => pc === "" && pane === undefined ? FIRST_HERE ? `/?${TODAY}=1` : "/" : `/?${new URLSearchParams({ machine: decodeURIComponent(pc.slice("/pc/".length)) || "local", ...pane === undefined ? { sidebar: "shown" } : { ws: pane.split(":")[0]!, pane, view }, ...stay })}`,
};

const way = app ?? browsers;
export const { home: HOME, app: APP, served: SERVED, openSocket, address, download, openAlone, today } = way;
/** The settings, which only today's Ovis has. Where these screens come first, closing them leads back to the one that is open now. */
export const settingsAt = (): string => FIRST_HERE ? `/?${new URLSearchParams({ settings: "menu", ...backHere() })}` : today();
const backHere = () => ({ [TODAY]: screenAt(location.href).slice(HOME.length) || "/" });
/** Where today's Ovis lets this device in, and then leads back. */
export const unlock = (): void => location.replace(`/?${new URLSearchParams(backHere())}`);
/** Somebody wants today's screens on this device from now on, and this one of them first. */
export const leaveFor = (href: string): void => { remember(SCREENS, "today"); location.assign(href); };
/** Every request of the client, whichever way it goes: what all of them say belongs here. */
export const fetch: Way["fetch"] = (url, init) => way.fetch(url, init?.method ? { ...init, headers: { "x-ovis-screen": width(), ...init.headers as Record<string, string> } } : init);
/** What is done is counted by how wide the window is (`Told` in next/protocol/v1.ts), and as today's client measures it. */
export const NARROW = "(max-width: 640px)";
export const width = (): "narrow" | "wide" => matchMedia(NARROW).matches ? "narrow" : "wide";

/** The address of the screen that `href` leads to, which begins with HOME; `location.href` has that of the one shown. */
export function screenAt(href: string): string {
  const { pathname, hash } = new URL(href, location.href);
  return HOME.includes("#") ? pathname + (hash || "#/") : pathname;
}
