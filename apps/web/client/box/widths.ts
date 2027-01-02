import { useEffect, useReducer } from "react";
import { recall, remember } from "../remember.ts";

/** How many pixels the pane beside the boxes has; null is half of the room. */
type Size = number | null;
/** By `address|tab`, the one that was given last is last. */
export type Widths = ReadonlyMap<string, Size>;

/** The width that was given last, in whichever tab, as an older page has it for all of them; and that of each tab. Both on this device. */
const LAST = "ovis:next-beside-boxes", OWN = "ovis:next-box-widths";
/** So many tabs have theirs kept. */
export const MOST = 100;

/** What is written down, which may be anything. */
export function read(raw: string | null): Map<string, Size> {
  try {
    const all: unknown = JSON.parse(raw ?? "[]"), isSize = (size: unknown): size is Size => size === null || (typeof size === "number" && size > 0);
    return new Map((Array.isArray(all) ? all as unknown[] : []).flatMap((one) => Array.isArray(one) && typeof one[0] === "string" && isSize(one[1]) ? [[one[0], one[1]] as const] : []));
  } catch { return new Map(); }
}
export function withWidth(all: Widths, tab: string, size: Size): Map<string, Size> {
  return new Map([...[...all].filter(([one]) => one !== tab), [tab, size] as const].slice(-MOST));
}

let own: Widths = read(recall(OWN)), last: Size = Number(recall(LAST)) || null;
function keep(tab: string, size: Size): void {
  own = withWidth(own, tab, size);
  // another window may have written those of other tabs since
  remember(OWN, JSON.stringify([...withWidth(read(recall(OWN)), tab, size)]));
}

/** What one begins with that this window knows no width of: another window may have given it one since, which stays. */
const begins = (tab: string): Size => { const there = read(recall(OWN)).get(tab); return there === undefined ? last : there; };

/**
 * The width that the boxes of a `tab` leave to its pane. A tab whose boxes come in sight for the first time begins with the
 * one that was given last, and has its own from then on, whatever somebody gives to another tab.
 */
export function useWidth(tab: string, inSight: boolean): [size: Size, resize: (size: Size) => void] {
  const [, draws] = useReducer((n: number) => n + 1, 0), has = own.get(tab), size = has !== undefined ? has : inSight ? begins(tab) : last;
  useEffect(() => { if (inSight && !own.has(tab)) keep(tab, size); }, [tab, inSight]);
  return [size, (size) => {
    last = size;
    remember(LAST, String(size ?? ""));
    keep(tab, size);
    draws();
  }];
}
