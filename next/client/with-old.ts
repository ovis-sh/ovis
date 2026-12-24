import { meant } from "../protocol/old-link.ts";
import type { Drafts } from "./drafts.ts";
import { inWords } from "./earlier.ts";
import { go } from "./go.ts";
import { isOpen, type Outbox, PASTED } from "./outbox.ts";
import { linkTo, ownOf, pcOf, type Pcs, workspacesOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { HOME, screenAt, today, visit } from "./way.ts";

/** Looks, once the PC's list is there, whether `opened`, the pane the page was opened at, is the one that its link meant, and goes to that one, in today's screens where these cannot show it. */
export function follow(all: Pcs, opened: string, ws: string): void {
  const [, address = "", pane] = /^((?:\/pc\/[^/]+)?)\/pane\/([^/]+)/.exec(opened.slice(HOME.length)) ?? [];
  if (pane === undefined) return;
  const look = (): void => {
    const pcs = all.views(), pc = pcs.find((one) => one.address === address);
    // an alert, say, of a PC with an older Ovis: only today's screens show its panes. Where that is the page's own, `leave` has more to do first
    if (pc?.connection === "update") { end(); if (pc !== ownOf(pcs) && screenAt(location.href) === opened) toEarlier(); return; }
    // one whose runtime has not answered yet still tells what was there before
    if (pc?.connection !== "live" || pcOf(pc)?.problem) return;
    end();
    if (screenAt(location.href) !== opened) return;
    const id = decodeURIComponent(pane), other = meant(workspacesOf(pc), id, ws);
    if (other === id) history.replaceState(history.state, "", opened); else go(linkTo(pc, other), true);
  };
  // whoever has begun to write is where they want to be, also after a reload
  const stay = (): void => { end(); if (screenAt(location.href) === opened) history.replaceState(history.state, "", opened); };
  const stop = all.subscribe(look), end = (): void => { stop(); for (const kind of ["input", "keydown"]) removeEventListener(kind, stay, true); };
  for (const kind of ["input", "keydown"]) addEventListener(kind, stay, true);
  look();
}

/** The PC has only today's screens now: to the same one of them. */
function toEarlier(): void {
  const [, pc = "", pane, face] = /^((?:\/pc\/[^/]+)?)\/pane\/([^/]+)(?:\/([^/]+))?/.exec(screenAt(location.href).slice(HOME.length)) ?? [];
  location.replace(pane === undefined ? today() : today(pc, decodeURIComponent(pane), face === "terminal" ? face : "chat"));
}
/** Somebody went back to an Ovis of before. It does not know what still waits here: that stands in the message box of its pane there, and is never sent by itself. */
export async function leave(outbox: Outbox, drafts: Drafts): Promise<void> {
  // what the screens have still to write down as they go
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  for (const { request, address, pane, what } of outbox.items().filter(isOpen)) {
    // that box cannot have files: they wait in the one of these screens, and their names say so there. A long paste is text again
    const files = what.kind === "message" ? what.files.map(({ file }) => file) : [], text = await inWords({ text: what.text ?? "", files });
    if (await outbox.take(request) && text) drafts.add(`${address}|${pane}`, { text, files: files.filter(({ name }) => !PASTED.test(name)) });
  }
  await drafts.saved();
  toEarlier();
}

const GUIDED = "ovis:next-guided";
/** Nothing is open on this PC, and nothing was chosen on this device: the guide for the first run, which today's screens have, and which leads back here. Once, for it may see no need to open. */
export function guide(): void {
  // one that begins there as somebody is let in, and is led away from, goes on
  if (["ovis:settings", GUIDED].some((name) => recall(name) !== null) || recall("ovis:setup-guide")?.includes('"open"') === false) return;
  remember(GUIDED, "1");
  if (recall(GUIDED) !== null) visit();
}
