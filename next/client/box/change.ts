import { remember } from "../remember.ts";
import { boxesOf, KEPT, KEPT_SHOWN, type Open, put, SHOWN, written } from "./open.ts";

/** So many workspaces have their boxes kept. */
const MOST = 50;
/** Changes the boxes of a `workspace`, or with `SHOWN` what is only shown. */
export function change(workspace: string, how: (all: readonly Open[]) => readonly Open[]): void {
  const before = boxesOf(workspace), after = how(before);
  if (after === before) return;
  // another tab may have written those of other workspaces since
  const isShown = workspace === SHOWN, key = isShown ? KEPT_SHOWN : KEPT, kept = written(key);
  kept.delete(workspace);
  // that nothing is shown is said too, or what an older page showed would come again
  if (isShown || after.length > 0) kept.set(workspace, after);
  remember(key, JSON.stringify([...kept].slice(-MOST)));
  if (isShown) try { sessionStorage.setItem(key, JSON.stringify([[SHOWN, after]])); } catch { /* until the page is loaded again */ }
  put(workspace, after);
}
