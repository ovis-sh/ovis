import type { Entry } from "../../protocol/v1.ts";
import { isTrouble } from "../outbox.ts";
import { isAsk, isPersons, type Row, type WorkRow } from "./rows.ts";

type Tool = Extract<Entry, { type: "tool" }>;

/** The one line in the place of what an agent did and said on its `way` to its last words. `took`: how long all of that was, null where nobody can tell. */
export interface TurnRow { kind: "turn"; id: string; way: readonly Row[]; took: number | null; open: boolean }
/** A row as it stands in the chat. `within`: the line of the turn that it belongs to, which is open. */
export interface Line { row: Row | TurnRow; within?: string }

/** Whether it is this row, by the id of any entry in it: a stretch of work that goes on further up since has another id then. */
export const isIn = (row: Row | TurnRow, id: string): boolean => row.kind === "work" ? row.entries.some((entry) => entry.id === id) : row.kind === "turn" ? row.id === id || row.way.some((one) => isIn(one, id)) : row.id === id;
/** The ids of all that a line stands for. */
export const idsOf = ({ way }: Pick<TurnRow, "way">): string[] => way.flatMap((row) => row.kind === "work" ? row.entries.map(({ id }) => id) : row.id);

/** The calls of tools in it, but for questions: those stay in sight. */
export const toolsOf = (way: readonly Row[]): Tool[] => way.flatMap((row) => row.kind === "work" ? row.entries.filter((entry): entry is Tool => entry.type === "tool" && !isAsk(entry)) : []);
/** What it asked somebody there, each in a row of its own. Where that was answered from here the `next` row tells it. */
function asksOf(row: Row, next: Row | undefined): Row[] {
  const asks = row.kind === "work" ? row.entries.filter(isAsk) : [];
  if (next?.kind === "sent") asks.pop();
  return asks.map((ask) => ({ kind: "work", id: ask.id, of: (row as WorkRow).of, entries: [ask], took: null }));
}

/** Whether somebody's word stands there, or one from outside with which a turn begins: the agent answers that by itself. */
const isWord = (row: Row): boolean => row.kind === "sent" ? row.sent.what.kind === "message" : row.kind === "entry" && (row.begins === true || isPersons(row.entry));
/** Words of the agent. A file that it handed to the person, or a picture that it drew, is none: that is what they asked for, and stays in sight. */
const isText = (row: Row): boolean => row.kind === "entry" && row.entry.type === "text" && !row.entry.hands && !row.entry.pictures;
/** Whether it was only on the way, where words of the agent come after it: also a request that failed and that it got over. Not where somebody stopped it, a usage limit, nor what changed. */
const isPassed = (row: Row): boolean => row.kind === "work" || isText(row) || (row.kind === "entry" && row.entry.type === "note" && !row.entry.limit && row.entry.of !== "stop");

/**
 * The rows, with what was done and said on the way to the last words of each turn as one line before those. `isOpen` says by
 * the id of an entry whether somebody has opened what it is in, `isWhole` whether that is not folded at all.
 */
export function fold(rows: readonly Row[], isOpen: (entry: string) => boolean, isWhole: (entry: string) => boolean): Line[] {
  const lines: Line[] = [];
  let part: Row[] = [], of: string | undefined;
  const over = (): void => { lines.push(...folded(part, isOpen, isWhole)); part = []; };
  for (const row of rows) {
    const next = row.kind === "sent" ? of : row.of;
    if (isWord(row) || next !== of) over();
    of = next;
    if (isWord(row)) lines.push({ row }); else part.push(row);
  }
  over();
  return lines;
}

/** What an agent did and said at one word of somebody. */
function folded(part: readonly Row[], isOpen: (entry: string) => boolean, isWhole: (entry: string) => boolean): Line[] {
  const last = part.findLastIndex(isText), said = part[last], way = part.slice(0, Math.max(last, 0)).filter(isPassed), tools = toolsOf(way).length;
  // a single step stands there itself
  if (said?.kind !== "entry" || said.entry.type !== "text" || tools === 0 || (tools === 1 && way.length === 1)) return part.map((row) => ({ row }));
  const ids = idsOf({ way });
  if (ids.some(isWhole)) return part.map((row) => ({ row }));
  const id = `turn:${ids.at(-1)!}`, open = ids.some(isOpen), turn: TurnRow = { kind: "turn", id, way, took: said.after, open }, on = new Set(way), { text } = said.entry;
  return part.flatMap((row, i): Line[] => {
    // what is copied is what one sees
    const own: Line[] = !on.has(row) ? [{ row: row.kind === "foot" && !open ? { ...row, text } : row }] : open ? [{ row, within: id }] : asksOf(row, part[i + 1]).map((row) => ({ row }));
    return row === way[0] ? [{ row: turn }, ...own] : own;
  });
}

/** The turn that a row stands in. What was sent from here is no part of the record. */
const turnOf = (row: Row | undefined): string | undefined => row === undefined || row.kind === "sent" ? undefined : row.of;
/** The first row of the turn that this one stands in; -1 where it is in none. */
export const beginOf = (rows: readonly Row[], at: number): number => { const turn = turnOf(rows[at]); return turn === undefined ? -1 : rows.findIndex((row) => turnOf(row) === turn); };

/** What somebody saw at work, as of the last time that it was told. */
export interface Watched {
  /** From the turn on that this entry is in nothing is folded; null where all is. */
  from: string | null;
  /** The first that was here of the last turn, or the last message from here where the record had not that yet (`isSent`). */
  newest: string | undefined; isSent: boolean;
  /** The last entry there was when the agent rested. */
  rest: string | undefined;
}

/**
 * Nothing is folded under somebody's eyes. A turn that they see at work stays as it is until somebody says the next thing. Where
 * the agent goes on by itself the one before stays too: they may be reading that. And for whoever does not follow the end of the
 * chat all of it does. `at` finds the row that an entry is in.
 */
export function watched(rows: readonly Row[], had: Watched | null, isAtWork: boolean, follows: boolean, at: (entry: string) => number): Watched {
  const tail = rows.at(-1), first = beginOf(rows, rows.findLastIndex(({ kind }) => kind !== "sent")), word = rows[first], end = rows.findLast((row) => row.kind === "entry" || row.kind === "work"), last = end?.kind === "work" ? end.entries.at(-1)!.id : end?.id;
  const isSent = tail?.kind === "sent" && tail.sent.what.kind === "message" && !isTrouble(tail.sent), newest = isSent ? tail.id : word?.id, was = had?.newest === undefined ? -1 : at(had.newest);
  // a turn whose beginning comes in from further up is the same one, and a message from here that is in the record now may belong to the one that is there
  const isNew = had !== null && (isSent ? newest !== had.newest : was >= 0 && (had.isSent ? was === first : beginOf(rows, was) !== first));
  let from = had?.from ?? null;
  if (from !== null && follows && isNew) {
    if (isSent || (word?.kind === "entry" && isPersons(word.entry))) from = null; else {
      const before = beginOf(rows, rows.findLastIndex(({ kind }, i) => i < first && kind !== "sent"));
      if (before >= 0 && at(from) < before) from = rows[before]!.id;
    }
  }
  // where nothing came since it had answered, what it is at is not here yet
  return { from: from ?? (isAtWork && (last !== had?.rest || isWord(end!)) ? word?.id ?? null : null), newest, isSent, rest: isAtWork ? had?.rest : last };
}
