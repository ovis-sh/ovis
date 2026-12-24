/**
 * The way from this client to its PCs, and the only one: whatever asks a PC for something goes through here. On a page
 * that a PC has served it is the browser's own. The phone apps and app.ovis.sh carry this client themselves and reach a
 * PC otherwise. They hand theirs in as `ovisWay` before it starts, so a new way is one file there and no change here.
 *
 * A `url` begins at the root of a PC: `/v1/…` is of the one the page belongs to, `/pc/:id/v1/…` of another.
 */
export interface Way {
  /** What the address of every screen of this client begins with. */
  readonly home: string;
  /** The app this client stands in, as the counts name its screens (`ios-app`). A browser's page has none, and tells itself what it is. */
  readonly app?: string;
  /** As the browser's own. The body is read while it still comes: that of `/v1/events` has no end. An answer 503 says that no PC was reached, and that none has heard of it. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  openSocket: (url: string) => WebSocket;
  /** What the browser opens by itself to show a file of a PC, in a picture, a player or a frame. Good until `signal`. */
  address: (url: string, signal: AbortSignal) => string | Promise<string>;
  /** Shows a file in a tab of its own; and puts one among the downloads of this device. */
  openAlone: (url: string) => void;
  download: (url: string) => void;
  /** The address of a pane in today's Ovis; without one, of today's Ovis itself. */
  today: (pc?: string, pane?: string, view?: string) => string;
}

declare global {
  // eslint-disable-next-line no-var -- only `var` declares what stands on globalThis
  var ovisWay: Way | undefined;
}

const browsers: Way = {
  home: "/next",
  fetch: (url, init) => globalThis.fetch(url, init),
  openSocket: (url) => new WebSocket(location.origin.replace("http", "ws") + url),
  address: (url) => url,
  openAlone: (url) => { window.open(url, "_blank", "noopener"); },
  download: (url) => { Object.assign(document.createElement("a"), { href: url, download: "" }).click(); },
  today: (pc = "", pane, view = "") => pane === undefined ? "/" : `/?${new URLSearchParams({ machine: decodeURIComponent(pc.slice("/pc/".length)) || "local", pane, view })}`,
};

const way = globalThis.ovisWay ?? browsers;
export const { home: HOME, app: APP, openSocket, address, openAlone, download, today } = way;
/** Every request of the client, whichever way it goes: what all of them say belongs here. */
export const fetch: Way["fetch"] = (url, init) => way.fetch(url, init?.method ? { ...init, headers: { "x-ovis-screen": width(), ...init.headers as Record<string, string> } } : init);
/** What is done is counted by how wide the window is (`Told` in next/protocol/v1.ts), and as today's client measures it. */
export const width = (): "narrow" | "wide" => matchMedia("(max-width: 640px)").matches ? "narrow" : "wide";
