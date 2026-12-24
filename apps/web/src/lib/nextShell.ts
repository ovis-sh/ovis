/**
 * The new screens (next/client) in the hosted shell and the phone apps, as a page of its own at `/s/<server_id>/next/`,
 * beside today's at `/s/<server_id>/` and inside the scope of an installed app.
 */

/**
 * The PCs whose new screens open at once: each by its id with the sign-in it was opened under last on today's page, the
 * one that was open last at the end. What today's page does for the account at each start (accountController.ts) is done
 * for these, and under another sign-in not yet.
 */
const READY = "ovis:next-ready";
/** The PCs as the new page showed them last (next/shown.ts), and as the account named them last (next/pcs.ts). It stands with them before it has read who is signed in. */
export const SHOWN = "ovis:next-pcs", LISTED = "ovis:next-account-pcs";
const OTHER_PC = "shell-pc-";

type Ready = readonly [serverId: string, signIn: string];

function ready(): Ready[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(READY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((one): one is Ready => Array.isArray(one) && one.length === 2 && one.every((part) => typeof part === "string")) : [];
  } catch { return []; }
}

/** `signIn` is the one it was opened under, empty where nobody was signed in; null: today's page is to open it again. */
export function setReady(serverId: string, signIn: string | null): void {
  const others = ready().filter(([id]) => id !== serverId);
  try { localStorage.setItem(READY, JSON.stringify(signIn === null ? others : [...others, [serverId, signIn]])); } catch { /* today's page asks the PC again */ }
}

/** The new page of this PC is open: it is the last one now, unless somebody has signed in or out since today's page opened it. */
export function stillReady(serverId: string, signIn = ready().find(([id]) => id === serverId)?.[1]): void {
  if (signIn === undefined) return;
  setReady(serverId, ready().some(([id, under]) => id === serverId && under === signIn) ? signIn : null);
}

/** The address of a PC as the new client has it: `machine` is as today's Ovis names it on the page of `serverId`. */
export const nextPc = (serverId: string, machine: string): string =>
  machine.startsWith(OTHER_PC) ? `/pc/${machine.slice(OTHER_PC.length)}` : `/pc/${serverId}${machine === "local" || !machine ? "" : `/pc/${encodeURIComponent(machine)}`}`;

/** And of a pane there, after its `home`. */
export function nextPane(serverId: string, machine: string, pane: string, view?: string | null): string {
  return `${nextPc(serverId, machine)}/pane/${encodeURIComponent(pane)}${view === "terminal" ? "/terminal" : ""}`;
}

export const nextHome = (serverId: string): string => `/s/${serverId}/next/#`;
