import type { Entry } from "../../protocol/v1.ts";
import type { Sent } from "../outbox.ts";

/** What stands in the chat, from top to bottom: an entry, a stretch of work folded to one line, or something sent from here. */
export type Row =
  | { kind: "entry"; id: string; entry: Exclude<Entry, { type: "tool" | "thinking" }> }
  | { kind: "work"; id: string; entries: Extract<Entry, { type: "tool" | "thinking" }>[]; since: number | null; until: number | null }
  | { kind: "sent"; id: string; sent: Sent };

/** The rows of a conversation, with the answers given from this device at their time and its messages at the end until the record has them. */
export function rowsOf(entries: readonly Entry[], sent: readonly Sent[]): Row[] {
  const answers = sent.filter(({ what }) => what.kind === "answer").sort((a, b) => askedAt(a) - askedAt(b));
  const rows: Row[] = [];
  let before: number | null = null;
  for (const entry of entries) {
    while (answers[0] && entry.at !== null && askedAt(answers[0]) < entry.at) rows.push(row(answers.shift()!));
    const last = rows.at(-1);
    if (entry.type !== "tool" && entry.type !== "thinking") rows.push({ kind: "entry", id: entry.id, entry });
    else if (last?.kind === "work") { last.entries.push(entry); last.until = entry.at ?? last.until; }
    else rows.push({ kind: "work", id: entry.id, entries: [entry], since: before ?? entry.at, until: entry.at });
    before = entry.at ?? before;
  }
  return [...rows, ...answers.map(row), ...sent.filter(({ what }) => what.kind === "message").map(row)];
}

/** By the PC's clock, as the entries are: a phone's own may be minutes off. */
const askedAt = ({ what, made }: Sent): number => what.kind === "answer" ? what.question.asked : made;

const row = (sent: Sent): Row => ({ kind: "sent", id: sent.request, sent });

const words = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Whether the record has the message by now: its words, after the entry that was the newest when it was written. */
export function hasArrived({ what, state, unsure }: Sent, entries: readonly Entry[]): boolean {
  // what never left is not there, though somebody may have written the same elsewhere
  if (what.kind !== "message" || state === "refused" || (state === "waiting" && !unsure)) return false;
  const from = entries.findIndex(({ id }) => id === what.after) + 1;
  // what it came after is not in sight: only one that was delivered may be anywhere here
  if (from === 0 && what.after !== null && state !== "delivered") return false;
  // files follow the words as paths, or as whatever the agent makes of them
  const mine = words(what.text), isMine = (said: string): boolean => what.files.length === 0 ? said === mine
    : mine ? said.startsWith(mine) : what.files.some(({ name, path }) => said.includes(words(path ?? name)));
  return entries.slice(from).some((entry) => entry.type === "user" && isMine(words(entry.text)));
}

/**
 * What of a pane's sent things the chat still shows: all that is open or went wrong, the answers since its oldest entry
 * here, as those before it are of another conversation or stand further up, and messages until the record has them. One that was delivered and never shows up there, as `/model`, goes once the agent is `resting`.
 */
export const shown = (sent: readonly Sent[], entries: readonly Entry[], resting: boolean, now = Date.now()): Sent[] => {
  const since = entries.find(({ at }) => at !== null)?.at ?? Infinity;
  return sent.filter((item) => item.what.kind === "answer" ? item.state !== "delivered" || askedAt(item) >= since
    : !hasArrived(item, entries) && !(item.state === "delivered" && resting && now - item.settled! > GONE_MS));
};
const GONE_MS = 20_000;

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
