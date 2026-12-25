import { useCallback, useMemo, useRef, useState } from "react";
import type { Row } from "./rows.ts";
import { leftAt } from "./scroll.ts";
import { beginOf, fold, idsOf, isIn, type Line, type Seen, type TurnRow, type Watched, watched } from "./turns.ts";

/** So long after somebody came back to a chat it may still be told what went on meanwhile. */
const BACK_MS = 5_000;
/** What is kept of a chat: whether it was in sight, since when, and whether the PC had told what is new, when it was looked at last. */
interface Kept { key: string | null; watched: Watched | null; touched: Set<string>; isSeen: boolean; since: number; heard: boolean }

/**
 * The rows of the chat `key` as they stand there: what led to the last words of a turn that is over is one line, but for what
 * somebody saw at work, or opened something in. `own` are the newest ones, and `further` those around what was found further up.
 * `isSeen`: the chat is in sight. `heard`: the PC has told what is new. What somebody does with a turn is kept by an entry in it,
 * whatever comes in above or below.
 */
export function useFolds({ key, own, further, isSeen, heard, nameOf, ...stands }: Omit<Seen, "looks"> & { key: string | null; own: readonly Row[]; further: readonly Row[] | undefined; isSeen: boolean; heard: boolean; nameOf: (row: Row) => string }): {
  further: Line[] | undefined; own: Line[]; /** Opens the turn that a line stands for, or closes it. */ toggle: (turn: TurnRow) => void; /** Opens the turn that an entry is folded in. */ open: (entry: string) => void; /** Somebody opened something in this row: its turn is not folded any more. */ touch: (row: string) => void;
} {
  const [opened, setOpened] = useState<{ key: string | null; ids: ReadonlySet<string> }>({ key: null, ids: new Set() }), kept = useRef<Kept>(null!);
  // the turn in which they left the chat is open when they come back
  if (opened.key !== key) { const left = key === null ? undefined : leftAt(key); setOpened({ key, ids: new Set(left === undefined ? [] : [left]) }); }
  if (kept.current?.key !== key) kept.current = { key, watched: null, touched: new Set(), isSeen, since: -BACK_MS, heard: false };
  const now = kept.current, at = (entry: string): number => own.findIndex((row) => row.kind !== "sent" && (isIn(row, entry) || nameOf(row) === entry));
  if (now.isSeen !== isSeen) { now.isSeen = isSeen; now.since = performance.now(); }
  now.watched = watched(own, now.watched, { ...stands, looks: isSeen && now.heard && performance.now() - now.since > BACK_MS }, at);
  now.heard = heard;
  const { from } = now.watched, whole = from === null ? own.length : Math.max(0, beginOf(own, at(from)));
  const isOpen = (id: string): boolean => opened.ids.has(id), isTouched = (id: string): boolean => now.touched.has(id);
  const ownLines = useMemo(() => [...fold(own.slice(0, whole), isOpen, isTouched), ...own.slice(whole).map((row): Line => ({ row }))], [own, whole, opened]);
  const furtherLines = useMemo(() => {
    if (!further) return undefined;
    // its last turn goes on in what is left out: what are its last words here may be on the way to others
    const last = beginOf(further, further.length - 1), rest = further.slice(Math.max(0, last));
    for (const { id } of rest) now.touched.add(id);
    return fold(further, isOpen, isTouched);
  }, [further, opened]);
  const toggle = useCallback((turn: TurnRow): void => setOpened(({ key, ids }) => { const all = new Set(ids), own = idsOf(turn); if (turn.open) for (const id of own) all.delete(id); else all.add(own.at(-1)!); return { key, ids: all }; }), []);
  const open = useCallback((entry: string): void => setOpened(({ key, ids }) => ({ key, ids: new Set(ids).add(entry) })), []);
  const touch = useCallback((row: string): void => { kept.current.touched.add(row); }, []);
  return { further: furtherLines, own: ownLines, toggle, open, touch };
}
