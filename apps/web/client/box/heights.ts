import type { Open } from "./open.ts";
import { frontOf, isFile, tabsIn } from "./with-open.ts";

/** Where a box stands in the column, the lowest number on top: the tabs share the place of the first of them, and a file on its own is below all others. */
export function orderOf(all: readonly Open[], box: Open): number {
  const tabs = tabsIn(all), at = all.indexOf(box);
  return tabs.includes(box) ? all.indexOf(tabs[0]!) : isFile(box) ? all.length + at : at;
}

/** No box is given so little that a next one could not be seen: the style keeps each as high as `LEAST_PX` whatever this says. */
const LEAST = 0.1;
export const LEAST_PX = 192;

/**
 * The boxes in sight from the top down, each with its `part` of the height, where 1 is an even one. One that nobody gave
 * a height gets what the others leave of that, so one that is closed and opened again is as high as it was.
 */
export function partsOf(all: readonly Open[]): { box: Open; part: number }[] {
  const tabs = tabsIn(all), front = frontOf(all);
  // the tabs have one height, also where one came after that was given
  const talls = all.filter((box) => box === front || !tabs.includes(box)).sort((one, other) => orderOf(all, one) - orderOf(all, other))
    .map((box) => ({ box, tall: box === front ? tabs.find(({ tall }) => tall !== undefined)?.tall : box.tall }));
  const sum = (of: readonly { tall?: number | undefined }[]): number => of.reduce((sum, { tall = 0 }) => sum + tall, 0);
  const free = talls.filter(({ tall }) => tall === undefined).length, each = Math.max(LEAST, (talls.length - sum(talls)) / free);
  const given = talls.map(({ box, tall = each }) => ({ box, tall })), by = talls.length / sum(given);
  return given.map(({ box, tall }) => ({ box, part: tall * by }));
}

/** The boxes once the line under the box `above` was drawn: that one has this `share` of what it has with the next one, and all others stay as high as they are. */
export function withShare(all: readonly Open[], above: number, share: number): readonly Open[] {
  const parts = partsOf(all), at = parts.findIndex(({ box }) => box.id === above), upper = parts[at], lower = parts[at + 1];
  if (!upper || !lower) return all;
  const both = upper.part + lower.part, tabs = tabsIn(all), front = frontOf(all);
  const talls = new Map(parts.map(({ box, part }) => [box, box === upper.box ? both * share : box === lower.box ? both * (1 - share) : part]));
  return all.map((box) => ({ ...box, tall: talls.get(tabs.includes(box) ? front! : box) }));
}
