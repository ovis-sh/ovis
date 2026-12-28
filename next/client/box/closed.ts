import { change, isFile, kindOf, type Place, withOpen } from "./open.ts";

/** What somebody closed on this page, the last one last, by its workspace: so many are kept. */
const closed = new Map<string, Place[]>(), MOST_CLOSED = 10;
export function close(workspace: string, id: number): void {
  change(workspace, (all) => {
    const box = all.find((one) => one.id === id);
    // an agent beside is opened from its own place, and the word of a helper is of the moment
    if (box && (isFile(box) || kindOf(box) === "web")) closed.set(workspace, [...closed.get(workspace) ?? [], { pane: box.pane, at: box.at }].slice(-MOST_CLOSED));
    return all.filter((one) => one.id !== id);
  });
}
export const canReopen = (workspace: string): boolean => (closed.get(workspace)?.length ?? 0) > 0;
/** Opens the one again that was closed last; `there`: whether its pane is. */
export function reopen(workspace: string, there: (pane: string) => boolean): void {
  for (let place = closed.get(workspace)?.pop(); place; place = closed.get(workspace)!.pop()) if (there(place.pane)) {
    const back = place;
    return change(workspace, (all) => withOpen(all, back));
  }
}
