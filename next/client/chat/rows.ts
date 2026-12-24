import type { Entry } from "../../protocol/v1.ts";
import { isTrouble, type Sent } from "../outbox.ts";

/** What stands in the chat, from top to bottom: an entry, a stretch of work folded to one line, what can be done with an answer, or something sent from here. */
export type Row =
  | { kind: "entry"; id: string; entry: Exclude<Entry, { type: "tool" | "thinking" }>; /** A word from outside, by another session or a task, with which a turn begins. */ begins?: boolean }
  | { kind: "work"; id: string; entries: Extract<Entry, { type: "tool" | "thinking" }>[]; /** How long the whole turn took, with its last stretch. */ took: number | null }
  | { kind: "foot"; id: string; text: string; at: number | null }
  | { kind: "sent"; id: string; sent: Sent };

/**
 * The rows of a conversation, with the answers given from this device at their time and its messages at the end until the
 * record has them. `resting`: the last turn is over too. `begun`: its beginning is here; without it nothing sums up what the
 * oldest turn said and how long it took. Without `thinking` nothing is told of what the model thought.
 */
export function rowsOf(entries: readonly Entry[], sent: readonly Sent[], { resting, thinking, begun = true }: { resting: boolean; thinking: boolean; begun?: boolean }): Row[] {
  const answers = sent.filter(({ what }) => what.kind === "answer").sort((a, b) => askedAt(a) - askedAt(b));
  const rows: Row[] = [];
  let turn: Entry[] = [], since: number | null = null, whole = begun, work: Extract<Row, { kind: "work" }> | undefined;
  const over = (): void => {
    const { id, at } = turn[0] ?? {}, end = turn.at(-1)?.at, start = since ?? at;
    if (whole && work && start && end && end > start) work.took = end - start;
    const said = turn.flatMap((entry) => entry.type === "text" && !entry.update ? [entry.text] : []);
    if (whole && said.length > 0) rows.push({ kind: "foot", id: `foot:${id}`, text: said.join("\n\n"), at: at ?? null });
    turn = [];
    whole = true;
    work = undefined;
  };
  for (const entry of entries) {
    while (answers[0] && entry.at !== null && askedAt(answers[0]) < entry.at) rows.push(row(answers.shift()!));
    const begins = entry.type === "note" && (entry.of === "session" || entry.of === "task") && isOver(turn);
    if (isPersons(entry) || begins) { over(); since = entry.at; } else turn.push(entry);
    const last = rows.at(-1);
    if (entry.type !== "tool" && entry.type !== "thinking") rows.push({ kind: "entry", id: entry.id, entry, begins });
    else if (entry.type === "thinking" && !thinking) continue;
    else if (last?.kind === "work") last.entries.push(entry);
    else rows.push(work = { kind: "work", id: entry.id, entries: [entry], took: null });
  }
  rows.push(...answers.map(row));
  if (resting) over();
  return [...rows, ...sent.filter(({ what }) => what.kind === "message").map(row)];
}

/** Whether an agent had nothing more to do: it answered, was stopped, or failed. What it changed is told after its last words. */
function isOver(turn: readonly Entry[]): boolean {
  const last = turn.findLast(({ type }) => type !== "files");
  return !last || last.type === "text" || (last.type === "note" && (last.of === "stop" || last.failed === true));
}

/** Whether a person said it, or ran it. */
export const isPersons = (entry: Entry): boolean => entry.type === "user" || (entry.type === "note" && entry.of === "output");

/** By the PC's clock, as the entries are: a phone's own may be minutes off. */
const askedAt = ({ what, made }: Sent): number => what.kind === "answer" ? what.question.asked : made;

const row = (sent: Sent): Row => ({ kind: "sent", id: sent.request, sent });

const words = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The entry that is this message, where the record has it by now: its words, after the entry that was the newest when it was written. */
function arrived({ what, state, unsure }: Sent, entries: readonly Entry[], taken: ReadonlySet<Entry>): Entry | undefined {
  // what never left is not there, though somebody may have written the same elsewhere
  if (what.kind !== "message" || state === "refused" || (state === "waiting" && !unsure)) return undefined;
  const from = entries.findIndex(({ id }) => id === what.after) + 1;
  // what it came after is not in sight: only one that was delivered may be anywhere here
  if (from === 0 && what.after !== null && state !== "delivered") return undefined;
  // files follow the words as paths, or as whatever the agent makes of them
  const mine = words(what.text), pictures = what.files.filter(({ file }) => isPicture(file)).length, isMine = (said: string): boolean => what.files.length === 0 ? said === mine
    : mine ? said.startsWith(mine) : what.files.some(({ name, path }) => said.includes(words(path ?? name)));
  return entries.slice(from).find((entry) => entry.type === "user" && !taken.has(entry) && (isMine(words(entry.text)) || (!mine && pictures > 0 && entry.pictures === pictures)));
}

/** What stands in a chat for an agent of which no record is found: it is no conversation yet. */
const SCREEN = "terminal";

/**
 * What of a pane's sent things the chat still shows: all that is open or went wrong, the answers since its oldest entry
 * here, as those before it are of another conversation or stand further up, and messages until the record has them. One that was delivered and never shows up there, as `/model`, goes once the agent is `resting`,
 * and `/clear` as soon as nothing is left of the conversation it was said in, with all that was said there before it.
 * A key that went into a dialog only where that went wrong: the dialog showed itself what came of it.
 */
export function shown(sent: readonly Sent[], entries: readonly Entry[], resting: boolean, conversation: string | null = null, now = Date.now()): Sent[] {
  const since = entries.find(({ at }) => at !== null)?.at ?? Infinity, taken = new Set<Entry>();
  const cleared = entries.length > 0 ? -1 : sent.findLastIndex(({ state, what }) => state === "delivered" && what.kind === "message" && what.after !== null && what.after !== SCREEN);
  return sent.filter((item, i) => {
    if (item.what.kind === "answer") return item.what.question.screen ? isTrouble(item) : item.state !== "delivered" || askedAt(item) >= since;
    // what arrived in another conversation stands there, and is not the same words said again in this one; the first words of one that is still empty may have been said before it had a name
    if (item.state === "delivered" && (entries.length > 0 || i <= cleared) && conversation !== null && item.what.conversation !== null && item.what.conversation !== conversation) return false;
    const entry = arrived(item, entries, taken);
    if (entry) taken.add(entry);
    return !entry && !(item.state === "delivered" && resting && (now - item.settled! > GONE_MS || i <= cleared));
  });
}
const GONE_MS = 20_000;

/** A file of this device that the chat shows as a picture. */
export const isPicture = ({ type }: Blob): boolean => type.startsWith("image/");

export type Kind = "edit" | "command" | "read" | "other";

/** What sort of work a tool does, by the names the agents give theirs. */
export function kindOf(name: string): Kind {
  const word = name.toLowerCase();
  if (word.includes("todo")) return "other";
  if (/edit|write|patch|replace|create_file/.test(word)) return "edit";
  if (/bash|shell|exec|command|terminal|^run/.test(word)) return "command";
  if (/read|grep|glob|search|find|^ls$|list|view|fetch/.test(word)) return "read";
  return "other";
}
