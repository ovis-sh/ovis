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
  /** The address of a pane in today's Ovis; without one, of today's Ovis itself. */
  today: (pc?: string, pane?: string, view?: string) => string;
}

declare global {
  // eslint-disable-next-line no-var -- only `var` declares what stands on globalThis
  var ovisWay: Way | undefined;
}

const browsers: Way = {
  home: "/next",
  served: true,
  fetch: (url, init) => globalThis.fetch(url, init),
  openSocket: (url) => new WebSocket(location.origin.replace("http", "ws") + url),
  openAlone: (url) => { window.open(url, "_blank", "noopener"); },
  today: (pc = "", pane, view = "") => pane === undefined ? "/" : `/?${new URLSearchParams({ machine: decodeURIComponent(pc.slice("/pc/".length)) || "local", pane, view })}`,
};

const way = globalThis.ovisWay ?? browsers;
export const { home: HOME, served: SERVED, openSocket, address, download, openAlone, today } = way;
/** Every request of the client, whichever way it goes: what all of them say belongs here. */
export const fetch: Way["fetch"] = (url, init) => way.fetch(url, init);

/** The address of the screen that `href` leads to, which begins with HOME; `location.href` has that of the one shown. */
export function screenAt(href: string): string {
  const { pathname, hash } = new URL(href, location.href);
  return HOME.includes("#") ? pathname + (hash || "#/") : pathname;
}
