import { MOST_LOOKS, Writing } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { fetch } from "./way.ts";

/** What the agent of a pane writes now, and after which entry of its conversation. */
export type Words = Pick<Writing, "conversation" | "after" | "text">;

/** The name of this page's stream of events. */
export const READER = Math.random().toString(36).slice(2);

/** The chats on the screen, by PC and pane. */
const looks = new Map<string, { pc: string | null; pane: string; hear: (words: Words) => void }>();
/** What this stream has told of each, which it goes on from. */
const texts = new Map<string, string>();
/** The stream that is open, and what it was told last of the chats on the screen. */
let stream: { told: string } | null = null, said: Promise<unknown> = Promise.resolve();

/** Tells `hear` what the agent of a pane writes, for a chat that is on the screen, until the function it answers is called. */
export function look(pc: string | null, pane: string, hear: (words: Words) => void): () => void {
  const key = `${pc ?? ""}|${pane}`, one = { pc, pane, hear };
  looks.set(key, one);
  say();
  return () => {
    if (looks.get(key) !== one) return;
    looks.delete(key);
    say();
  };
}

/** The stream of events begins, or it ended: a new one knows nothing yet. */
export function streams(now: boolean): void {
  if (now === (stream !== null)) return;
  stream = now ? { told: "" } : null;
  texts.clear();
  say();
}

/** Tells the PC which chats somebody sees, once more whenever the page is hidden or seen again: one after the other, as the last word counts. One with an older Ovis knows nothing of that. */
export function say(): void {
  said = said.then(async () => {
    const panes = document.hidden ? [] : [...looks.values()].slice(-MOST_LOOKS).map(({ pc, pane }) => ({ pc: pc ?? undefined, pane })), to = stream, now = JSON.stringify({ reader: READER, panes });
    if (!to || now === to.told || (!to.told && panes.length === 0)) return;
    const answer = await fetch("/v1/look", { method: "POST", body: now, signal: within(10_000) });
    if (answer.status >= 500) throw new Error(`The look was answered ${answer.status}`);
    to.told = now;
  }).catch(() => { setTimeout(say, 3_000); });
}

/** An event that is none of the list. */
export function hear(event: unknown): void {
  const { data } = Writing.safeParse(event);
  if (!data) return;
  const key = `${data.pc ?? ""}|${data.pane}`, text = (texts.get(key) ?? "").slice(0, data.keep) + data.text;
  texts.set(key, text);
  looks.get(key)?.hear({ conversation: data.conversation, after: data.after, text });
}
