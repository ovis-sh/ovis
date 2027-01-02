/** A page has so many pixels across at least, in which a usual site can stand: a narrower box shows it smaller. */
const LEAST_PX = 500;
/** No side of it has more: a PC takes no larger one (packages/wire/v1.ts). */
export const MOST_PX = 4_000;
/** How large a page can be shown, as a part of its usual size. Smaller, it has more room: what stood beyond the edge of the box is in it then. */
export const SIZES = [1, 0.9, 0.75, 0.67, 0.5] as const;
export type Shown = (typeof SIZES)[number];

interface Side { clientWidth: number; clientHeight: number }

/** So many pixels of the page go into one of the box. */
export function into({ clientWidth, clientHeight }: Side, shown: Shown): number {
  const usual = Math.max(1, LEAST_PX / (clientWidth || 1));
  // both sides at once, or it would not be of the shape of its box any more
  return Math.max(usual, Math.min(usual / shown, MOST_PX / Math.max(clientWidth, clientHeight, 1)));
}

/**
 * The room that a page has in `box`, on a screen of so many `dots` to a pixel, and no sharper than `sharpest`. One that is shown
 * smaller than usual has a dot for each of its pixels all the same, where it would have that usually: with fewer Chrome leaves out
 * thin lines, as the border of a field.
 */
export function roomIn(box: Side, shown: Shown, dots: number, sharpest: number): { width: number; height: number; sharpness: number } {
  const by = into(box, shown), side = (pixels: number): number => Math.max(1, Math.min(MOST_PX, Math.floor(pixels * by + 0.01))), least = Math.min(1, dots / into(box, 1));
  return { width: side(box.clientWidth), height: side(box.clientHeight), sharpness: Math.max(0.1, Math.min(sharpest, Math.max(least, dots / by))) };
}
