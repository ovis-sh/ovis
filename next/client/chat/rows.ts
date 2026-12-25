import type { Entry } from "../../protocol/v1.ts";
import { isOpen, isTrouble, openedIn, type Sent } from "../outbox.ts";
import { kindOf } from "./did.ts";
import type { ChatView } from "./reader.ts";

export type Failed = Extract<Entry, { type: "note" }>;
/** What stands in the chat, from top to bottom: an entry, a stretch of work folded to one line, what can be done with an answer, or something sent from here. `of`: the turn it belongs to, by the entry that one began with; "" where that is not here. */
export type Row =
  | { kind: "entry"; id: string; of: string; entry: Exclude<Entry, { type: "tool" | "thinking" }>; /** For how long the agent had been at it by then, since somebody last said something; null where nobody can tell. */ after: number | null; /** A word from outside, by another session or a task, with which a turn begins. */ begins?: boolean; /** Said while the agent worked: its turn goes on. */ during?: boolean; /** Requests that failed and were tried again: this one, which is the first of them, and those right after it. */ tries?: readonly Failed[] }
  | WorkRow
  | { kind: "foot"; id: string; of: string; text: string; at: number | null }
  | SentRow;
/** `took`: how long it was from what stands before it until what stands after it; null while it goes on, and where nobody can tell. `turn`, with the last of a turn that took much longer: how long all of that did. */
export type WorkRow = { kind: "work"; id: string; of: string; entries: Extract<Entry, { type: "tool" | "thinking" }>[]; took: number | null; turn?: number };
/** `waits`, at the last of the messages that wait for the agent, which is at something else: how many they are, and since when. `behind`: it goes only after another one that is on its way. */
type SentRow = { kind: "sent"; id: string; sent: Sent; waits?: { n: number; since: number }; behind?: true; /** A command of which only the terminal has an answer. */ silent?: boolean };

/**
 * The rows of a conversation, with the answers given from this device at their time and its messages at the end until the
 * record has them. `resting`: the last turn is over too. `begun`: its beginning is here; without it nothing sums up what the
 * oldest turn said and how long it took. Without `thinking` nothing is told of what the model thought.
 * `above`: by its request, above which entry one stands (`aboveOf`). Where that is not here it stays at the end.
 * `waits`: from which of the messages that went they wait for the agent, as it is at the one before or at something else; null
 * where none does. A command is carried out at once, or nobody can tell.
 */
export function rowsOf(entries: readonly Entry[], sent: readonly Sent[], { resting, thinking, begun = true, waits = null, above }: { resting: boolean; thinking: boolean; begun?: boolean; waits?: number | null; above?: ReadonlyMap<string, string> | undefined }): Row[] {
  const answers = sent.filter(({ what }) => what.kind === "answer").sort((a, b) => askedAt(a) - askedAt(b));
  const rows: Row[] = [];
  let own = sent.filter(({ what }) => what.kind === "message").map(row);
  // what came since somebody last said something, and whether that, and the beginning of the turn it belongs to, is here
  let part: Entry[] = [], whole = begun, since: number | null = null, timed = begun;
  // the last stretch of work of this turn; whether it goes on: since when, for how long a person was asked in it, and when something was told beside it
  let work: WorkRow | undefined, open: { since: number | null; asked: number; beside?: number | null } | null = null;
  // for how long a person was asked in this turn, and when what stands before the next stretch was told, undefined where that is not here
  let asked = 0, from: number | null | undefined = begun ? null : undefined;
  const askedFor = asking();
  // the turn that this belongs to; and since when the agent is at what somebody last said, or later by as long as a person was asked since
  let of = "", spoken: number | null = null;
  const close = (at: number | null | undefined): void => {
    if (work && open?.since && at && at < Infinity && at - open.asked > open.since) work.took = at - open.asked - open.since;
    open = null;
  };
  const told = (): void => {
    const said = part.flatMap((entry) => entry.type === "text" && !entry.update ? [entry] : []), last = said.at(-1);
    // what its program noted since stands below that
    if (whole && last) rows.splice(rows.findLastIndex((row) => row.kind === "entry" ? !isAside(row.entry) : row.kind !== "sent" || row.sent.what.kind !== "message") + 1, 0, { kind: "foot", id: `foot:${part[0]!.id}`, of, text: said.map(({ text }) => text).join("\n\n"), at: last.at });
  };
  const over = (): void => {
    // of a call it is told when it began, and of the last one nothing when it was over; but with a question its work was
    const last = part.findLast(isDone) ?? part.at(-1), end = last?.type === "tool" && !isAsk(last) ? null : last?.at, start = since ?? part[0]?.at, took = timed && start && end ? end - asked - start : 0;
    close(end);
    if (work && took - (work.took ?? 0) >= 5_000 && took * .9 > (work.took ?? 0)) work.turn = took;
    told();
    timed = true;
    work = undefined;
    asked = 0;
  };
  for (const [entry, how] of heard(entries, begun)) {
    // what a yes allowed runs from then on, and nobody knows for how long the person was asked for it
    for (; answers[0] && entry.at !== null && askedAt(answers[0]) < entry.at; from = null) { close(isProse(answers[0]) ? askedAt(answers[0]) : null); rows.push(row(answers.shift()!)); }
    if (how === "during") told(); else if (how) { over(); since = entry.at; from = null; of = entry.id; }
    const waited = askedFor(entry, how);
    asked += waited;
    if (spoken) spoken += waited;
    const after = spoken && how !== "begins" && entry.at && entry.at < Infinity ? entry.at - spoken : null;
    if (how) spoken = entry.at;
    if (open) open.asked += waited;
    if (how) { part = []; whole = true; }
    if (above?.size) {
      const isBelow = ({ id }: SentRow): boolean => above.get(id) === entry.id;
      rows.push(...own.filter(isBelow));
      own = own.filter((one) => !isBelow(one));
    }
    if (!how || how === "woken") part.push(entry);
    const last = rows.at(-1);
    if (entry.type !== "tool" && entry.type !== "thinking") {
      // what is told beside the work may come long after it, and with what changed no time is told
      if (!open || !(entry.type === "files" || isAside(entry))) close(entry.at); else if (entry.type !== "files") open.beside ??= entry.at;
      from = entry.at;
      // with a key of the terminal, and the line across the chat says it
      if (entry.type === "note" && entry.of === "output" && /^Compacted \([^()\n]+\)$/.test(entry.text)) continue;
      rows.push({ kind: "entry", id: entry.id, of, entry, after, begins: how === "begins" && !isPersons(entry), during: how === "during" });
      // its record has the command that made the conversation shorter only after that
      if (last?.kind === "entry" && last.entry.type === "note" && last.entry.of === "summary" && entry.type === "user" && /^\/compact(?!\S)/.test(entry.text) && (entry.at ?? Infinity) < (last.entry.at ?? 0)) rows.push(...rows.splice(-2, 1).map((summary) => ({ ...summary, of }) as Row));
    } else if (entry.type === "thinking" && !thinking) continue;
    else if (last?.kind === "work") last.entries.push(entry);
    else {
      close(open?.beside);
      rows.push(work = { kind: "work", id: entry.id, of, entries: [entry], took: null });
      open = { since: from === null ? entry.at : from ?? null, asked: 0 };
    }
  }
  rows.push(...answers.map(row));
  if (resting) over();
  const count = (all: SentRow[], since: (sent: Sent) => number): void => { const last = all.at(-1); if (last) last.waits = { n: all.length, since: since(all[0]!.sent) }; };
  const here = own.filter(({ sent }) => isOpen(sent)), first = here.find(({ sent }) => sent.turn) ?? here[0];
  for (const one of here) if (one !== first) one.behind = true;
  if (waits !== null) count(own.filter(({ sent }) => sent.state === "delivered" && !sent.opened && !isUnwritten(sent)).slice(waits), ({ settled }) => settled!);
  return [...retried(rows), ...own];
}

/** What may stand between a request that failed and what the agent did next, without being that. */
const isBetween = (row: Row | undefined): boolean => row?.kind === "entry" && (row.entry.type === "files" || (row.entry.type === "note" && !row.entry.failed && !row.entry.limit && row.entry.of !== "stop"));
/** The rows with one for all requests in a row that failed and were tried again. The last one says what went wrong as long as nothing came after it. */
function retried(rows: readonly Row[]): Row[] {
  const failedIn = (row: Row | undefined): Failed | null => row?.kind === "entry" && row.entry.type === "note" && row.entry.failed && !row.entry.limit ? row.entry : null;
  const all: Row[] = [];
  let run: { id: string; tries: Failed[] } | null = null;
  rows.forEach((row, i) => {
    const failed = failedIn(row);
    if (!failed && run && isBetween(row)) { all.push(row); return; }
    const next = failed && rows.slice(i + 1).find((next) => !isBetween(next));
    if (!failed || !next || !(failedIn(next) || next?.kind === "work" || (next?.kind === "entry" && next.entry.type === "text"))) { run = null; all.push(row); return; }
    if (run) { run.tries.push(failed); return; }
    all.push({ ...row as Extract<Row, { kind: "entry" }>, ...run = { id: row.id, tries: [failed] } });
  });
  return all;
}

/**
 * What an entry is to the turns: a word of a person, or of a session or a task that woke the agent, with which one `begins`; a
 * person's `during` one, which goes on; or the first that an agent did or said that was `woken` by something of which its record
 * tells nothing here, as the end of a command. The others belong to the turn that is there.
 */
type How = "begins" | "during" | "woken" | null;

/** The entries, each with what it is to the turns. `begun`: nothing comes before the first of them. */
function* heard(entries: readonly Entry[], begun: boolean): Generator<[Entry, How]> {
  // the last the agent did since somebody last said something, whether that is here, and whether it was said while the agent worked
  let did: Entry | null = null, whole = begun, goes = false;
  for (const entry of entries) {
    const own = isPersons(entry), rested: boolean = did ? isOver(did) : !goes;
    const how: How = own ? rested || (did && isCut(did, entry)) ? "begins" : "during"
      : entry.type === "note" && (entry.of === "session" || entry.of === "task") ? rested && (did || whole) ? "begins" : null
      : did?.type === "text" && did.ends && isDone(entry) && entry.type !== "note" ? "woken" : null;
    if (how) { whole = true; goes = how === "during"; }
    if (isDone(entry)) did = entry; else if (how) did = null;
    yield [entry, how];
  }
}

/**
 * When the last turn of these entries began, or later by as long as a person was asked in it; null where that is not here.
 * `since`: when the agent set to work by its status, which is a little before the first that is seen of it.
 */
export function begunAt(entries: readonly Entry[], begun: boolean, since?: number): { at: number | null } | null {
  let from: { at: number | null } | null = null, last: Entry | undefined;
  const askedFor = asking(since);
  for (const [entry, how] of heard(entries, begun)) {
    const waited = askedFor(entry, how);
    if (how === "woken" && last?.at && entry.at && since && since > last.at && since < entry.at) from = { at: since }; else if (how && how !== "during") from = { at: entry.at };
    else if (from?.at) from.at += waited;
    last = entry;
  }
  // it has the answer, and has done nothing with it yet
  if (from?.at) from.at += askedFor(null, null);
  return from;
}

/**
 * Tells of one entry after the other for how long a person was asked before it: that was their time, and not the agent's.
 * What it called beside the question began in the same moment. The agent set to work again at `since` by its status, which is
 * nearer to the answer than the first that is seen of it.
 */
function asking(since?: number): (entry: Entry | null, how: How) => number {
  let from: number | null = null;
  return (entry, how) => {
    if (how && how !== "during") from = null;
    const at = entry ? entry.at : since, until = from && since && since > from && at && since < at ? since : at, waited = from && until && until < Infinity ? Math.max(0, until - from) : 0;
    if (waited > 0) from = null;
    if (entry && isAsk(entry)) from ??= entry.at;
    return waited;
  };
}
export const isAsk = (entry: Entry): boolean => entry.type === "tool" && kindOf(entry.name) === "ask";

/** The last of them that tells how the agent stands: not what its program notes beside it, nor what changed, which is told after its last words. */
export const lastTold = (entries: readonly Entry[]): Entry | undefined => entries.findLast((entry) => entry.type !== "files" && !isAside(entry));
/** Whether nothing is to be done after it: an answer, a stop, an error, or what a command of the person's own printed. */
export const isEnd = (last: Entry | undefined): boolean => last !== undefined && (last.type === "note" && last.of === "output" || (isDone(last) && isOver(last)));

/**
 * Whether the record says that the turn is over: somebody stopped it, or its program wrote that it is. An answer alone does
 * not, as an agent may go on by itself after it. Nor is it over where a message waits that it takes up at once.
 */
export function hasEnded(view: ChatView | null, sent: readonly Sent[]): boolean {
  if (view?.from !== "record" || view.writing || view.waits) return false;
  const carried = printedBy(sent, view);
  const last = lastTold(view.entries);
  if (!view.runs?.over && !(last?.type === "note" && last.of === "stop")) return false;
  const has = found(sent, view);
  return !sent.some(({ request, what, state, entry, opened }) => what.kind === "message" && state === "delivered" && !opened && entry === undefined && !has.has(request) && !carried.get(request));
}

/** What its program notes beside a turn, as what was done while nobody looked. */
export const isAside = (entry: Entry): boolean => entry.type === "note" && !entry.failed && (entry.of === undefined || entry.of === "summary");
/** Whether the agent did or said it, or was kept from it. */
const isDone = (entry: Entry): boolean => entry.type === "tool" || entry.type === "thinking" || entry.type === "text" || (entry.type === "note" && (entry.of === "stop" || entry.failed === true));
/** Whether an agent whose last deed this is had nothing more to do: it answered, was stopped, or failed. */
const isOver = (last: Entry): boolean => (last.type === "text" && !last.update) || last.type === "note";

/** After so long without a word the agent was not at it any more: its program was closed, and somebody took the conversation up again. */
const SILENT_MS = 30 * 60_000;
/** Whether its work had been cut off after `last`, though nothing says so, when somebody said this. */
const isCut = (last: Entry, { at }: Entry): boolean => (last.type === "tool" && last.ok === null) || (at !== null && last.at !== null && at - last.at > SILENT_MS);

/** Whether a person said it, or ran it. */
export const isPersons = (entry: Entry): boolean => entry.type === "user" || (entry.type === "note" && entry.of === "output");

/** Whether the agent asked it itself, which its record tells, and not its program before a call. */
const isProse = ({ what }: Sent): boolean => what.kind === "answer" && what.question.prose === true;
/** By the PC's clock, as the entries are: a phone's own may be minutes off. */
const askedAt = ({ what, made }: Sent): number => what.kind === "answer" ? what.question.asked : made;

type Message = Extract<Sent["what"], { kind: "message" }>;
const row = (sent: Sent): SentRow => ({ kind: "sent", id: sent.request, sent });

/** Claude's record has a blank after the `!` of a command for the shell. */
const words = (text: string): string => text.replace(/\s+/g, " ").trim().replace(/^! ?/, "! ");

/** What stands in a chat for an agent of which no record is found: it is no conversation yet. */
const SCREEN = "terminal";
type Of = Pick<ChatView, "conversation" | "entries">;

/** Whether it was written in another conversation. There it stands, and its ids may be the same as here. */
const isElsewhere = ({ conversation }: Message, view: Of): boolean => conversation !== null && view.conversation !== null && conversation !== view.conversation;

/** Where the entries begin that came after it was written; null where that place is not here, and undefined where nothing tells it, as before the chat was there. */
function placeOf({ after }: Message, { entries }: Of): number | null | undefined {
  return after === null || after === SCREEN ? undefined : entries.findIndex(({ id }) => id === after) + 1 || null;
}

/** What `Sent.entry` calls an entry. */
const nameIn = ({ conversation }: Of) => ({ id }: Entry): string => `${conversation} ${id}`;

/** Whether this entry is the message, by its words. Files follow them as paths, or as whatever the agent makes of them. */
function isSaid(entry: Entry, { text, files }: Message): boolean {
  if (entry.type !== "user") return false;
  const mine = words(text), said = words(entry.text), pictures = files.filter(({ file }) => isPicture(file)).length;
  return files.length === 0 ? said === mine : mine ? said.startsWith(mine) : (pictures > 0 && entry.pictures === pictures) || files.some(({ name, path }) => said.includes(words(path ?? name)));
}

/**
 * By its request, the entry that each message of `sent` is, of those of which that was not known yet. No entry is two of them.
 * One whose place is here goes before one that may be anywhere, and one that was delivered, or is on its way, before one of
 * which nobody knows whether it arrived. Of one whose place is not here nothing is said: the same words may be another's.
 */
export function found(sent: readonly Sent[], view: Of): Map<string, string> {
  const all = new Map<string, string>(), taken = new Set(sent.map(({ entry }) => entry)), nameOf = nameIn(view);
  const open = sent.flatMap((item) => {
    const { what, state, unsure, entry } = item;
    // what never left is not there, though somebody may have written the same elsewhere
    if (what.kind !== "message" || entry !== undefined || isElsewhere(what, view) || state === "refused" || (state === "waiting" && !unsure)) return [];
    const place = placeOf(what, view);
    return place === null ? [] : [{ item, what, place, rank: place === undefined ? 3 : state === "delivered" ? 0 : state === "unclear" || state === "missing" ? 2 : 1 }];
  });
  for (const { item, what, place } of open.sort((a, b) => a.rank - b.rank || (a.rank === 3 ? b.item.made - a.item.made : 0))) {
    const entry = view.entries.slice(place).find((entry) => isSaid(entry, what) && !taken.has(nameOf(entry)) && (place !== undefined || (entry.at ?? Infinity) > item.made - CLOCKS_MS));
    if (!entry) continue;
    taken.add(nameOf(entry));
    all.set(item.request, nameOf(entry));
  }
  return all;
}

/** What agents take without a word of it in their record: a command, but not a path, code for Python, a block of context, and "." or "c", that let Oh My Pi go on. */
const UNWRITTEN = /^\s*(?:\/[^\s/]*(?:\s|$)|[!<]|\$\$?\s|[.c]\s*$)/;
export const isUnwritten = ({ what }: Sent): boolean => what.kind === "message" && UNWRITTEN.test(what.text);

/**
 * Whether the agent took a message and its record goes on without it: from where that was written, all that somebody said
 * is another message from here. Where that place is not here, or this one may have been joined to another, nobody can tell,
 * nor in a conversation without a word: it may be the one after that.
 */
export function isMissing({ request, what, state, entry }: Sent, view: ChatView, sent: readonly Sent[], has: ReadonlyMap<string, string>): boolean {
  if (what.kind !== "message" || state !== "delivered" || entry !== undefined || has.has(request) || UNWRITTEN.test(what.text) || view.from !== "record" || what.conversation !== view.conversation) return false;
  const place = placeOf(what, view) ?? null, mine = words(what.text), nameOf = nameIn(view);
  const others = new Map(sent.flatMap((one) => one.what.kind === "message" ? [[one.entry ?? has.get(one.request), words(one.what.text)] as const] : []));
  const holds = (said: string): boolean => mine ? ` ${said} `.includes(` ${mine} `) : what.files.some(({ name, path }) => said.includes(words(path ?? name)));
  return place !== null && view.entries.slice(place).every((said) => {
    const other = others.get(nameOf(said));
    return said.type !== "user" || (other !== undefined && (words(said.text) === other || !holds(words(said.text))));
  });
}

/**
 * Of commands that were carried out and that the record does not have, by their requests: the entry that is what one
 * printed, which says itself nothing of who asked; null where the record has nothing at all since.
 */
export function printedBy(sent: readonly Sent[], view: ChatView, has: ReadonlyMap<string, string> = found(sent, view)): Map<string, string | null> {
  const all = new Map<string, string | null>(), taken = new Set<string>();
  const commands = view.from !== "record" ? [] : sent.flatMap(({ request, what, state, entry, opened, settled, made }) =>
    what.kind === "message" && state === "delivered" && !opened && entry === undefined && !has.has(request) && /^\s*\/[^\s/]*(?:\s|$)/.test(what.text) && !isElsewhere(what, view) ? [{ request, what, settled, made }] : []);
  for (const [i, { request, what, settled }] of commands.entries()) {
    // the first thing said has no place to count from: then the times tell
    const place = placeOf(what, view), near = ({ at }: Entry): boolean => at === null || Math.abs(at - settled!) < CLOCKS_MS;
    if (place === null) continue;
    const since = (place === undefined ? view.entries.filter(near) : view.entries.slice(place)).filter((one) => !isAside(one) && !taken.has(one.id)), next = since.find(isPersons);
    // where fewer printed something than were sent, what came only after the next one was sent is not of this one
    const later = commands[i + 1], rest = commands.length - i, printed = since.filter((one) => isPersons(one) && one.type === "note").length;
    if (later && later.what.after === what.after && printed > 0 && printed < rest && next?.type === "note" && next.at !== null && next.at >= later.made) { if (!TOLD_ELSEWHERE.test(what.text)) all.set(request, null); }
    else if (next?.type === "note" && near(next)) { taken.add(next.id); all.set(request, next.id); } else if (since.length === 0 && !TOLD_ELSEWHERE.test(what.text)) all.set(request, null);
  }
  return all;
}

/** Of these the chat shows by itself what came of them, or there is nothing left that could. */
const TOLD_ELSEWHERE = /^\s*\/(?:compact|compress|clear|new)\b/i;
/** So long it is said of a command that its answer is in the terminal. */
const SILENT_FOR_MS = 10 * 60_000;
/**
 * What was delivered and is over, though the record never had it, as `/model`: the agent has rested since, or has no
 * record; not one that `isMissing`, or may stand further up, or opened a view that may be there still, or whose output is here. A command also
 * where the agent came to something that was sent after it.
 */
export function spent(sent: readonly Sent[], view: ChatView, resting: boolean, now = Date.now()): Set<string> {
  const has = found(sent, view), opened = openedIn(sent, now), carried = printedBy(sent, view, has), last = sent.findLastIndex(({ request, entry }) => entry !== undefined || has.has(request));
  const isOver = (item: Sent, at: number): boolean => item.what.kind === "message" && item.state === "delivered" && item.entry === undefined && !has.has(item.request)
    && !carried.get(item.request) && !(carried.has(item.request) && now - item.settled! < SILENT_FOR_MS)
    && (((resting || view.from !== "record") && now - item.settled! > GONE_MS && item !== opened && !isAbove(item, view) && !isMissing(item, view, sent, has)) || (at < last && isUnwritten(item)));
  return new Set(sent.filter(isOver).map(({ request }) => request));
}

/** The command that makes a conversation shorter. */
const SHORTENS = /^\s*\/(?:compact|compress)(?!\S)/i;
/**
 * By its request, above which entry a message stands. One that went wrong: above the first that was sent from here after that. Who
 * sent it had seen what went wrong, at the end; what was said elsewhere moves it nowhere, as nobody may have seen it here. And a
 * command that made the conversation shorter, of which many a record has no word: above the line that says so.
 */
export function aboveOf(sent: readonly Sent[], view: Of, has: ReadonlyMap<string, string>): Map<string, string> {
  const of = `${view.conversation} `, said = sent.flatMap(({ request, made, entry = has.get(request) }) => entry?.startsWith(of) ? [{ made, id: entry.slice(of.length) }] : []);
  const nextOf = (one: Sent): { id: string } | undefined => {
    const { what, state } = one, place = what.kind === "message" && state === "delivered" && SHORTENS.test(what.text) && !isElsewhere(what, view) && placeOf(what, view);
    return isTrouble(one) ? said.find(({ made }) => made > one.settled!) : typeof place === "number" ? view.entries.slice(place).find((entry) => entry.type === "note" && entry.of === "summary") : undefined;
  };
  return new Map(sent.flatMap((one) => { const next = nextOf(one); return next ? [[one.request, next.id]] : []; }));
}

const sinceOf = (entries: readonly Entry[]): number => entries.find(({ at }) => at !== null)?.at ?? Infinity;
/** The clocks of two devices differ by less. */
const CLOCKS_MS = 10 * 60_000;
/** So many entries are read by themselves for the beginning of a turn, or for what was sent further up. */
export const MANY = 400;
/** Whether it was written further up in this conversation than what is here, so that only older entries tell what became of it. */
export const isAbove = (item: Sent, view: ChatView): boolean => item.what.kind === "message" && item.entry === undefined && (item.state === "delivered" || item.state === "unclear" || item.state === "missing")
  && !isUnwritten(item) && view.entries.length < MANY && view.from === "record" && view.before !== null && !isElsewhere(item.what, view) && placeOf(item.what, view) === null && sinceOf(view.entries) > item.made - CLOCKS_MS;

/**
 * What of a pane's sent things the chat still shows: all that is open or went wrong, the answers since its oldest entry
 * here, as those before it are of another conversation or stand further up, and messages until the record has them. One
 * that was delivered is not shown while its place is not here, nor once it is `spent`, and `/clear` as soon as nothing is
 * left of the conversation it was said in, with all that was said there before it.
 * A key that went into a dialog only where that went wrong: the dialog showed itself what came of it.
 */
export const shown = (sent: readonly Sent[], view: ChatView | null, resting: boolean, now = Date.now()): Sent[] => {
  const entries = view?.entries ?? [], since = sinceOf(entries), has = view && found(sent, view), done = view && spent(sent, view, resting, now), carried = view && printedBy(sent, view, has!);
  const cleared = entries.length > 0 ? -1 : sent.findLastIndex(({ state, what }) => state === "delivered" && what.kind === "message" && what.after !== null && what.after !== SCREEN);
  const isEarlier = (item: Sent, what: Message): boolean => view?.from === "record" && entries.length > 0
    && (isElsewhere(what, view) || placeOf(what, view) === null || (placeOf(what, view) === undefined && item.made < since));
  return sent.filter((item, i) => {
    const { what, state } = item;
    if (what.kind === "answer") return what.question.screen ? isTrouble(item) : state !== "delivered" || askedAt(item) >= since;
    if (item.entry !== undefined || has?.has(item.request)) return false;
    // it stands above what it printed
    if (carried?.get(item.request)) return true;
    return state !== "delivered" || !(isEarlier(item, what) || done?.has(item.request) || (i <= cleared && (resting || (view !== null && isElsewhere(what, view)))));
  });
};
/** So long after it was delivered, and in a rest of the agent, the record has a message or never will. */
export const GONE_MS = 20_000;

/** A file of this device that the chat shows as a picture. */
export const isPicture = ({ type }: Blob): boolean => type.startsWith("image/");
