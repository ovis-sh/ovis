import { paneStorageId } from "../../../../packages/protocol/machines.ts";

/**
 * How long a close this device asked for is remembered, from the request and again from its answer:
 * the pane leaves the roster a moment after herdr answers, and a pane that never leaves must not
 * keep the mark until a reload.
 */
export const OWN_CLOSE_HOLD_MS = 10_000;

const asked = new Map<string, number>();

/**
 * A pane close this device asked for (the pane's Close button, its menu, the shortcut, the command
 * palette, the Agents list). The pane the selection lands on next is this person's own move, not an
 * automatic pick: see `keyboardAfterClose`. A refused close leaves no mark.
 */
export function closingPaneHere<T>(machineId: string, paneId: string, request: Promise<T>, now: () => number = Date.now): Promise<T> {
  const key = paneStorageId(machineId, paneId);
  for (const [other, at] of asked) if (now() - at >= OWN_CLOSE_HOLD_MS) asked.delete(other);
  asked.set(key, now());
  return request.then((answer) => { asked.set(key, now()); return answer; }, (reason: unknown) => { asked.delete(key); throw reason; });
}

export function closedHere(machineId: string, paneId: string | null, now: number = Date.now()): boolean {
  if (paneId === null) return false;
  const at = asked.get(paneStorageId(machineId, paneId));
  return at !== undefined && now - at < OWN_CLOSE_HOLD_MS;
}

/**
 * Whether the pane the selection lands on after its pane closed takes the keyboard. A pane that
 * closed by itself or from another device is an automatic pick and takes none, so nothing is typed
 * into a pane nobody chose. After a close asked for here the keyboard was in the closed pane or on
 * its Close button, both gone with it: left on the page, every key would be dropped while the next
 * pane is drawn as the current one. A focus that is anywhere else (the Agents list, a dialog's
 * opener) stays where it is.
 */
export function keyboardAfterClose(own: boolean, doc: Pick<Document, "activeElement" | "body"> = document): boolean {
  return own && (doc.activeElement === null || doc.activeElement === doc.body);
}
