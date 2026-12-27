import { panesIn } from "../protocol/shape.ts";
import type { Change, Pane, Pin } from "../protocol/v1.ts";
import { guardWith } from "./layout.ts";
import type { PcView } from "./pc.ts";
import { ownOf, paneOf, pcOf, pinsIn, tabsOf, todays, workspacesOf } from "./pcs.ts";
import { editShared } from "./shared-edit.ts";
import { isOwn, isReached } from "./way.ts";
import { t } from "./words.ts";

/**
 * A pinned agent that somebody locked is closed from nowhere in Ovis, on no device (apps/web/src/lib/paneLocks.ts). herdr
 * itself or a script still can. The PC of the page keeps the locks, and tells them with its pins.
 */
let pcs: readonly PcView[] = [];
/** What is locked or unlocked here, by its pin, from the press on until the pins tell the same; and no longer than that takes, as somebody else may change it back. */
const settled = new Map<string, boolean>(), SETTLES_MS = 10_000;
const keyOf = ({ pc, id }: Pin): string => `${pc ?? "local"}:${id}`;
export function followLocks(now: readonly PcView[]): void {
  pcs = now;
  for (const pin of pinsIn(pcs)) if (pin.kind === "pane" && settled.get(keyOf(pin)) === (pin.locked === true)) settled.delete(keyOf(pin));
}

export const pinOf = (pc: PcView, pane: Pane): (Pin & { on: PcView }) | undefined => {
  // one PC may be there twice, by an address of its own and behind another
  const pin = pinsIn(pcs).find(({ on, kind, id }) => (on.address === pc.address || (on.server !== undefined && on.server === pc.server)) && kind === "pane" && id === todays(pane));
  return pin && { ...pin, locked: settled.get(keyOf(pin)) ?? pin.locked };
};
export const isLocked = (pc: PcView, pane: Pane): boolean => pinOf(pc, pane)?.locked === true;

/** The locked agent that would end with one of these changes at the PC there, or lose its lock. */
export function lockedBy(address: string, ...changes: readonly Change[]): Pane | undefined {
  const pc = pcs.find((one) => one.address === address);
  if (!pc) return undefined;
  const spaces = workspacesOf(pc), ends = changes.flatMap((what) => what.do === "close" ? [what.pane] : what.do === "close_tab" ? spaces.flatMap((one) => tabsOf(pc, one)).filter(({ id }) => id === what.tab).flatMap(({ shape }) => panesIn(shape))
    : what.do === "close_workspace" || what.do === "delete_worktree" ? spaces.find(({ id }) => id === what.workspace)?.panes ?? []
    // herdr gives it another id there. The PC of the page takes the lock along on itself and on those behind it, and hears nothing of one that this device reaches by itself
    : (what.do === "to_workspace" || what.do === "bring") && isReached(address) && !isOwn(address) ? [what.pane] : []);
  return ends.flatMap((id) => paneOf(pc, id) ?? []).find((pane) => isLocked(pc, pane));
}
guardWith((address, wanted) => { const locked = lockedBy(address, wanted); return locked ? t.isLocked(locked.title) : null; });

/** What to say of a lock on another PC, which does not know it: the PC of the page keeps it, and names it with what it passes on. An older Ovis there does not hear that. */
export function weakAt(pin: Pin): string | null {
  const on = pinsIn(pcs).find((one) => keyOf(one) === keyOf(pin))?.on;
  return on && !isOwn(on.address) ? [t.lockHere(on.name, ownOf(pcs).name), pcOf(on)?.locks !== true && t.lockOlder(on.name)].filter(Boolean).join(" ") : null;
}
/** Locks a pinned agent for all devices, or lets go of it. Why that was not done, or null. */
export async function lock(own: PcView, pin: Pin, on: boolean): Promise<string | null> {
  const key = keyOf(pin);
  settled.set(key, on);
  const why = await editShared(own, ["agentLocks", "lockedAgents"], (kept) => {
    const locks = Array.isArray(kept["lockedAgents"]) ? kept["lockedAgents"].filter((one) => typeof one === "string") : [];
    return locks.includes(key) === on ? null : on && kept["agentLocks"] !== true ? false : { lockedAgents: on ? [...locks, key] : locks.filter((one) => one !== key) };
  });
  if (why !== null) settled.delete(key);
  else setTimeout(() => { settled.delete(key); }, SETTLES_MS);
  return why;
}
