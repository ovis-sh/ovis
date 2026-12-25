import { useCallback, useMemo, useRef, useState } from "react";
import type { Row } from "./rows.ts";
import { leftAt } from "./scroll.ts";
import { beginOf, fold, idsOf, isIn, type Line, type TurnRow, type Watched, watched } from "./turns.ts";

/**
 * The rows of the chat `key` as they stand there: what led to the last words of a turn that is over is one line, but for what
 * somebody saw at work, or opened something in. `own` are the newest ones, and `further` those around what was found further up.
 * `follows`: somebody reads at the end. What they do with a turn is kept by an entry in it, whatever comes in above or below.
 */
export function useFolds({ key, own, further, isAtWork, follows, nameOf }: { key: string | null; own: readonly Row[]; further: readonly Row[] | undefined; isAtWork: boolean; follows: boolean; nameOf: (row: Row) => string }): {
  further: Line[] | undefined; own: Line[]; /** Opens the turn that a line stands for, or closes it. */ toggle: (turn: TurnRow) => void; /** Opens the turn that an entry is folded in. */ open: (entry: string) => void; /** Somebody opened something in this row: its turn is not folded any more. */ touch: (row: string) => void;
} {
  const [opened, setOpened] = useState<{ key: string | null; ids: ReadonlySet<string> }>({ key: null, ids: new Set() }), kept = useRef<{ key: string | null; watched: Watched | null; touched: Set<string> }>({ key: null, watched: null, touched: new Set() });
  // the turn in which they left the chat is open when they come back
  if (opened.key !== key) { const left = key === null ? undefined : leftAt(key); setOpened({ key, ids: new Set(left === undefined ? [] : [left]) }); }
  if (kept.current.key !== key) kept.current = { key, watched: null, touched: new Set() };
  const now = kept.current, at = (entry: string): number => own.findIndex((row) => row.kind !== "sent" && (isIn(row, entry) || nameOf(row) === entry));
  now.watched = watched(own, now.watched, isAtWork, follows, at);
  // where that is not here any more, all that is came after it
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
