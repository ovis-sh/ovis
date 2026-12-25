import { useSyncExternalStore } from "react";
import { recall, remember } from "../remember.ts";
import { HOME } from "../way.ts";

/**
 * What a box shows: the end of its address (`file/…`, `changes`, `web/…`, `helper/…`), of the pane it was opened from.
 * Behind a `;` stands how a text wrote the name of the file.
 */
export interface Place { pane: string; at: string }
/** What stands for a page in an address while somebody is about to name one. */
export const NO_PAGE = "-";
/** A box beside a pane, on a PC. `was`: what stood in it before, the last one last. */
export interface Open extends Place { id: number; pinned?: boolean; was: readonly Place[] }

const BOX = /^((?:\/pc\/[^/]+)*)\/pane\/([^/]+)\/(file\/[^/]+|changes|web\/[^/]+|helper\/[^/]+)$/;
/** The box an address leads to, and the address of its PC. */
export function placeOf(path: string): Place & { pc: string } | null {
  const [, pc, pane, at] = path.startsWith(HOME) && BOX.exec(path.slice(HOME.length)) || [];
  return pane === undefined ? null : { pc: pc!, pane: decodeURIComponent(pane), at: at! };
}

/** What it shows, however it was named. */
export const thingAt = (at: string): string => at.split(";")[0]!;
const same = (one: Place, other: Place): boolean => thingAt(one.at) === thingAt(other.at) && one.pane === other.pane;
/** Boxes of one kind take each other's place. */
const kindOf = ({ at }: Place): string => at === "changes" ? "file" : at.split("/")[0]!;

/**
 * The boxes once `place` is open: where it stands already; else in the place of a box of its kind, the one the click came
 * from (`from`) before the last; else in a new one. One that is pinned or being edited (`busy`) keeps what it shows.
 */
export function withOpen(all: readonly Open[], { pane, at }: Place, { from, busy = [], instead = false }: { from?: number | undefined; busy?: readonly number[]; /** The other face of what it shows: no step to go back to. */ instead?: boolean } = {}): readonly Open[] {
  const place = { pane, at };
  // where it found nothing it looks again for the name that was pressed now
  if (all.some((box) => same(box, place))) return at.includes(";") && !all.some((box) => box.at === at) ? all.map((box) => same(box, place) ? { ...box, at } : box) : all;
  const free = all.filter((box) => kindOf(box) === kindOf(place) && !box.pinned && !busy.includes(box.id));
  const into = free.find(({ id }) => id === from) ?? free.at(-1);
  if (!into) return [...all, { ...place, id: Math.max(0, ...all.map(({ id }) => id)) + 1, was: [] }];
  return all.map((box) => box === into ? { ...box, ...place, was: instead ? box.was : [...box.was, { pane: box.pane, at: box.at }].slice(-20) } : box);
}
/** The box `id` as it was a step before. */
export const withBack = (all: readonly Open[], id: number): readonly Open[] =>
  all.map((box) => box.id === id && box.was.length > 0 ? { ...box, ...box.was.at(-1)!, was: box.was.slice(0, -1) } : box);

/**
 * What stands in `box` goes on to `at`, unless something else was opened there meanwhile, of which it may not know yet.
 * `meant`: that is the file its name stood for. Where it was open already, there or in another box, all is as it was before.
 */
export function withNext(all: readonly Open[], box: Open, at: string, meant = false): readonly Open[] {
  if (!all.includes(box)) return all;
  const before = box.was.at(-1), place = { pane: box.pane, at }, stands = meant && all.some((other) => other !== box && same(other, place));
  if (meant && before && (stands || same(before, place))) return withBack(all, box.id);
  return stands ? all.filter((other) => other !== box) : all.map((other) => other === box ? { ...box, at } : other);
}

/** The boxes of each workspace, on this device: the one that was changed last is last. */
const KEPT = "ovis:next-boxes", MOST = 50;
const NONE: readonly Open[] = [];
const changed = new Set<() => void>();
const isPlace = (value: unknown): value is Place => typeof (value as Place | null)?.at === "string" && typeof (value as Place).pane === "string";
/** `face` was the other face of the pane, for a day: it is no box any more. */
const isOpen = (value: unknown): value is Open => isPlace(value) && value.at !== "face" && typeof (value as Open).id === "number" && Array.isArray((value as Open).was) && (value as Open).was.every(isPlace);

function written(): Map<string, readonly Open[]> {
  try {
    const all: unknown = JSON.parse(recall(KEPT) ?? "[]");
    return new Map((Array.isArray(all) ? all as [string, unknown][] : []).flatMap((entry) => Array.isArray(entry) && Array.isArray(entry[1]) ? [[String(entry[0]), entry[1].filter(isOpen)] as const] : []));
  } catch { return new Map(); }
}
const now = written();

export function change(workspace: string, how: (all: readonly Open[]) => readonly Open[]): void {
  const before = now.get(workspace) ?? NONE, after = how(before);
  if (after === before) return;
  now.set(workspace, after);
  // another tab may have written those of other workspaces since
  const all = written();
  all.delete(workspace);
  if (after.length > 0) all.set(workspace, after);
  remember(KEPT, JSON.stringify([...all].slice(-MOST)));
  for (const tell of changed) tell();
}
const subscribe = (tell: () => void): (() => void) => { changed.add(tell); return () => { changed.delete(tell); }; };
export const useOpen = (workspace: string): readonly Open[] => useSyncExternalStore(subscribe, () => now.get(workspace) ?? NONE);
