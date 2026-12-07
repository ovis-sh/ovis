/** The command that brought the browser to this history entry, not a list of PCs or a credential.
 * A bookmark carries none of it. Back returns to the list rather than starting another launch.
 * `handoff` refers to a one-use pairing continuation in the account store; the URL never carries it.
 */
export interface ShellRoute {
  readonly visited?: true;
  readonly list?: true;
  readonly resume?: true;
  readonly launchedPc?: string;
  readonly tried?: readonly string[];
  readonly join?: string;
  /** Resume asking the PC for approval; never inferred from a legacy denial of account-key open. */
  readonly requestJoin?: true;
  readonly subject?: { readonly id: string; readonly serverId: string };
  readonly handoff?: string;
}

export function shellRoute(): ShellRoute {
  return window.history.state?.ovisRoute ?? {};
}

export function setShellRoute(change: Partial<{ [K in keyof ShellRoute]: ShellRoute[K] | undefined }>): void {
  const route = { ...shellRoute(), ...change };
  window.history.replaceState({ ...window.history.state, ovisRoute: route }, "");
}

/** The history entry and its command move together, including on engines without the Navigation API.
 * A same-document join keeps the current shell (and its sheet); another PC gets a new document.
 */
export function goToShell(path: string, replace: boolean): void {
  const url = new URL(path, window.location.href);
  const oldURL = window.location.href;
  const sameDocument = url.pathname === window.location.pathname && url.search === window.location.search && url.hash !== "";
  const next = { ovisRoute: shellRoute() };
  if (replace) window.history.replaceState(next, "", url);
  else {
    window.history.replaceState({ ...window.history.state, ovisRoute: { visited: true, list: true } }, "");
    window.history.pushState(next, "", url);
  }
  if (sameDocument) window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: url.href }));
  else window.location.reload();
}
