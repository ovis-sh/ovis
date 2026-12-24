import { Writing } from "../protocol/v1.ts";
import { fetch } from "./way.ts";

/** What the agent of a pane writes now, and after which entry of its conversation. */
export type Words = Pick<Writing, "conversation" | "after" | "text">;

/** The name of this page's stream of events. */
export const READER = Math.random().toString(36).slice(2);

/** The chats on the screen, by PC and pane. */
const looks = new Map<string, { pc: string | null; pane: string; text: string; hear: (words: Words) => void }>();
let open = false, told = false, said: Promise<unknown> = Promise.resolve();

/** Tells `hear` what the agent of a pane writes, for a chat that is on the screen, until the function it answers is called. */
export function look(pc: string | null, pane: string, hear: (words: Words) => void): () => void {
  const key = `${pc ?? ""}|${pane}`, one = { pc, pane, text: "", hear };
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
  if (open === now) return;
  open = now;
  say();
}

/** Tells the PC which chats somebody sees, once more whenever the page is hidden or seen again: one after the other, as the last word counts. One with an older Ovis knows nothing of that. */
export function say(): void {
  said = said.then(async () => {
    if (!open || !(told ||= looks.size > 0)) return;
    const panes = document.hidden ? [] : [...looks.values()].map(({ pc, pane }) => ({ pc: pc ?? undefined, pane }));
    await fetch("/v1/look", { method: "POST", body: JSON.stringify({ reader: READER, panes }) });
  }).catch(() => { setTimeout(say, 3_000); });
}

/** An event that is none of the list. */
export function hear(event: unknown): void {
  const { data } = Writing.safeParse(event), one = data && looks.get(`${data.pc ?? ""}|${data.pane}`);
  // it goes on from words of an earlier look
  if (!one || data.keep > one.text.length) return;
  one.text = one.text.slice(0, data.keep) + data.text;
  one.hear({ conversation: data.conversation, after: data.after, text: one.text });
}
