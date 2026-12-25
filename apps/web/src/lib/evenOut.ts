import type { PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";
import { splitPath } from "./paneCanvas.ts";

type PaneLayoutSplit = PaneLayoutSnapshot["splits"][number];

export interface SplitRatioChange { readonly path: boolean[]; readonly ratio: number }

const EVEN_ENOUGH = 0.005;

/**
 * The split ratios that give every pane in a run the same share of it: a split's first side gets
 * its panes along the split's direction over the panes of both sides, where a side split across
 * counts as its longest run. Only splits off by more than half a percent are listed, parents first,
 * each kept inside the 0.1 to 0.9 herdr accepts.
 */
export function evenRatios(layout: PaneLayoutSnapshot): SplitRatioChange[] {
  const byPath = new Map<string, PaneLayoutSplit>();
  for (const split of layout.splits) {
    const path = splitPath(split.id);
    if (path !== null) byPath.set(key(path), split);
  }
  const units = (path: boolean[], direction: PaneLayoutSplit["direction"]): number => {
    const split = byPath.get(key(path));
    if (!split) return 1;
    const first = units([...path, false], direction);
    const second = units([...path, true], direction);
    return split.direction === direction ? first + second : Math.max(first, second);
  };
  const changes: SplitRatioChange[] = [];
  const visit = (path: boolean[]): void => {
    const split = byPath.get(key(path));
    if (!split) return;
    const first = units([...path, false], split.direction);
    const ratio = Math.min(0.9, Math.max(0.1, first / (first + units([...path, true], split.direction))));
    if (Math.abs(ratio - split.ratio) > EVEN_ENOUGH) changes.push({ path, ratio });
    visit([...path, false]);
    visit([...path, true]);
  };
  visit([]);
  return changes;
}

const key = (path: boolean[]): string => path.map((side) => (side ? "1" : "0")).join("");
