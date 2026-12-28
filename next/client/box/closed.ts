import { change, isFile, kindOf, type Place, withOpen } from "./open.ts";

/** What somebody closed on this page, the last one last, each with its workspace, `address|id`: so many are kept. */
let closed: readonly (Place & { home: string })[] = [];
const MOST_CLOSED = 10;
export function close(home: string, id: number): void {
  change(home, (all) => {
    const box = all.find((one) => one.id === id);
    // an agent beside is opened from its own place, and the word of a helper is of the moment
    if (box && (isFile(box) || kindOf(box) === "web")) closed = [...closed, { home, pane: box.pane, at: box.at }].slice(-MOST_CLOSED);
    return all.filter((one) => one.id !== id);
  });
}
/** `of`: a workspace, or `address|` for all of a PC. */
const isOf = (of: string) => ({ home }: { home: string }): boolean => of.endsWith("|") ? home.startsWith(of) : home === of;
export const canReopen = (of: string): boolean => closed.some(isOf(of));
/** Opens the one again that was closed last, and says beside which pane; `there`: whether its pane is. */
export function reopen(of: string, there: (pane: string) => boolean): string | undefined {
  for (let last = closed.findLast(isOf(of)); last; last = closed.findLast(isOf(of))) {
    const { home, ...place } = last;
    closed = closed.filter((one) => one !== last);
    if (!there(place.pane)) continue;
    change(home, (all) => withOpen(all, place));
    return place.pane;
  }
  return undefined;
}
