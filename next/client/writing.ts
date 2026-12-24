import { MOST_LOOKS, Writing } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { fetch, isReached } from "./way.ts";

/** What the agent of a pane writes now, and after which entry of its conversation. */
export type Words = Pick<Writing, "conversation" | "after" | "text">;

/** The name of this page's streams of events. */
export const READER = Math.random().toString(36).slice(2);

/** The chats on the screen, by the address of their PC and their pane. */
const looks = new Map<string, { address: string; pane: string; hear: (words: Words) => void }>();
/** Those whose stream is open. */
const open = new Set<Writings>();

/** Tells `hear` what the agent of a pane writes, for a chat that is on the screen, until the function it answers is called. */
export function look(address: string, pane: string, hear: (words: Words) => void): () => void {
  const key = `${address}|${pane}`, one = { address, pane, hear };
  looks.set(key, one);
  say();
  return () => {
    if (looks.get(key) !== one) return;
    looks.delete(key);
    say();
  };
}

/** Tells the PCs which chats somebody sees, once more whenever the page is hidden or seen again. */
export function say(): void { for (const one of open) one.say(); }

/** What the agents of the PC at an address write, and those of the PCs behind it, as its stream of events tells it. */
export class Writings {
  /** The stream that is open, and what it was told last of the chats on the screen. */
  #stream: { told: string } | null = null;
  /** What it has told of each, which it goes on from. */
  readonly #texts = new Map<string, string>();
  #said: Promise<unknown> = Promise.resolve();

  constructor(private readonly at: string) {}

  /** The stream begins, or it ended: a new one knows nothing yet. */
  streams(now: boolean): void {
    if (now === (this.#stream !== null)) return;
    this.#stream = now ? { told: "" } : null;
    this.#texts.clear();
    if (now) open.add(this); else open.delete(this);
    this.say();
  }

  /** One after the other, as the last word counts. A PC with an older Ovis knows nothing of that. */
  say(): void {
    this.#said = this.#said.then(async () => {
      const behind = this.#behind(""), panes = document.hidden ? [] : [...looks.values()].flatMap(({ address, pane }) =>
        address === this.at ? { pane } : address.startsWith(behind) && !isReached(address) ? { pc: decodeURIComponent(address.slice(behind.length)), pane } : []).slice(-MOST_LOOKS);
      const to = this.#stream, now = JSON.stringify({ reader: READER, panes });
      if (!to || now === to.told || (!to.told && panes.length === 0)) return;
      const answer = await fetch(`${this.at}/v1/look`, { method: "POST", body: now, signal: within(10_000) });
      if (answer.status >= 500) throw new Error(`The look was answered ${answer.status}`);
      to.told = now;
    }).catch(() => { setTimeout(() => this.say(), 3_000); });
  }

  /** An event that is none of the list. */
  hear(event: unknown): void {
    const { data } = Writing.safeParse(event);
    if (!data) return;
    const key = `${data.pc === undefined ? this.at : this.#behind(data.pc)}|${data.pane}`, text = (this.#texts.get(key) ?? "").slice(0, data.keep) + data.text;
    this.#texts.set(key, text);
    looks.get(key)?.hear({ conversation: data.conversation, after: data.after, text });
  }

  #behind(pc: string): string { return `${this.at}/pc/${encodeURIComponent(pc)}`; }
}
