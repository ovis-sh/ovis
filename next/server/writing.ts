import type { Entry, Writing as Event } from "../protocol/v1.ts";
import { Writing as Written } from "../protocol/v1.ts";
import { Stream } from "../protocol/stream.ts";
import type { Records, Screen, Written as Words } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import type { Chats } from "./chats.ts";
import type { List } from "./list.ts";
import type { Runtime } from "./runtime.ts";

/** What is told of a pane: the words, their conversation, and its newest entry. */
export type Told = Pick<Event, "conversation" | "after" | "text">;
const NOTHING: Told = { conversation: null, after: null, text: "" };

/** Where it is told, on this PC or on another one. */
export interface Source {
  /** Calls `changed` whenever the pane has something else, until the function it answers is called. */
  follow(pane: string, changed: () => void): () => void;
  now(pane: string): Told;
}

/** From one look at a screen to the next: nobody reads faster, and a phone is not woken more often. */
const LOOK_MS = 150;
/** So long after a message, or after it was at work, an agent is looked at though nothing says that it works. */
const GRACE_MS = 5_000;
/** So long words are still told that have gone from the screen: the record gets them only when they are complete. */
const HOLD_MS = 3_000;
/** No record agreed with the terminal: it is asked again after this. */
const AGAIN_MS = 1_000;

interface Watched { changed: Set<() => void>; told: Told; until: number }
/** What is known of the agent in a pane, from one look to the next. */
interface Turn {
  agent: string;
  read(screen: Screen): Words | null;
  screen: Screen;
  words: Words | null;
  /** When they were last on the screen. */
  at: number;
  asks: boolean;
  tried: number;
  /** The part these words are of; null while no record is known for it. */
  part: number | null;
  chat: { conversation: string; records: Records; record: string } | null;
  mark: string;
  cursor: string | null;
  /** The newest texts of the record, the last one last, and its newest entry of any kind. */
  texts: { id: string; text: string }[];
  last: string | null;
  /** The record has the words of this part. */
  landed: boolean;
}

/** What the agents write in the chats that somebody looks at, and only while somebody does. */
export class Writing implements Source {
  #watched = new Map<string, Watched>();

  constructor(private readonly runtime: Runtime, private readonly chats: Chats, private readonly list: List) {}

  follow(pane: string, changed: () => void): () => void {
    const watched = this.#watched.get(pane) ?? { changed: new Set(), told: NOTHING, until: 0 };
    watched.changed.add(changed);
    if (this.#watched.get(pane) !== watched) {
      this.#watched.set(pane, watched);
      void this.#watch(pane, watched);
    }
    return () => {
      watched.changed.delete(changed);
      if (watched.changed.size === 0 && this.#watched.get(pane) === watched) this.#watched.delete(pane);
    };
  }

  now(pane: string): Told { return this.#watched.get(pane)?.told ?? NOTHING; }

  /** Something was typed into it: it may begin to work before the runtime says so. */
  expect(pane: string): void {
    const watched = this.#watched.get(pane);
    if (watched) watched.until = Date.now() + GRACE_MS;
  }

  async #watch(pane: string, watched: Watched): Promise<void> {
    let turn: Turn | undefined;
    for (; watched.changed.size > 0; await Bun.sleep(LOOK_MS)) {
      const { agent: runs, status, background } = this.list.pane(pane) ?? {}, agent = runs && agentOf(runs.id);
      if (!agent?.writes) continue;
      if (status !== "idle" && status !== "done" && !background) this.expect(pane);
      if (Date.now() > watched.until) continue;
      if (turn?.agent !== agent.id) turn = { agent: agent.id, read: agent.writes(), screen: "", words: null, at: 0, asks: false, tried: 0, part: null, chat: null, mark: "", cursor: null, texts: [], last: null, landed: false };
      // a pane that ends just now, or a record that is written anew: the next look tells
      const told = await this.#look(pane, turn).catch(() => null);
      if (!told || (told.text === watched.told.text && (!told.text || told.conversation === watched.told.conversation))) continue;
      watched.told = told;
      for (const changed of watched.changed) changed();
    }
  }

  /** null: as before. */
  async #look(pane: string, turn: Turn): Promise<Told | null> {
    const screen = await this.runtime.screen(pane), now = Date.now();
    if (screen !== turn.screen) {
      const asks = Boolean(agentOf(turn.agent)?.question?.(screen));
      if (asks && !turn.asks) {
        // the list looks once a second, and only where the runtime says that somebody has to answer
        this.list.expect(pane);
        void this.list.refresh();
      }
      const words = turn.read(screen);
      if (words && words.part !== turn.part) turn.part = null;
      Object.assign(turn, { screen, asks, words });
    }
    if (turn.words) turn.at = now;
    if (turn.part === null) {
      if (!turn.words || now - turn.tried < AGAIN_MS) return null;
      const { chat } = await this.chats.find(pane);
      turn.tried = now;
      if (!chat?.sure) return null;
      Object.assign(turn, { part: turn.words.part, chat, mark: "", cursor: null, texts: [], last: null, landed: false, tried: 0 });
    }
    if (await this.#landed(turn)) void this.list.refresh();
    const text = turn.landed || now - turn.at > HOLD_MS ? "" : turn.words?.text ?? null;
    return { conversation: turn.chat!.conversation, after: turn.last, text: text ?? this.now(pane).text };
  }

  /** Reads what is new in the record; true when that has the words now. */
  async #landed(turn: Turn): Promise<boolean> {
    const { records, record } = turn.chat!, mark = await records.mark(record);
    if (mark !== turn.mark) {
      const first = turn.cursor === null, { entries, after } = (first ? null : await records.read(record, { after: turn.cursor! })) ?? (await records.read(record))!;
      const texts = entries.filter((entry: Entry) => entry.type === "text").filter(({ id }) => !turn.texts.some((known) => known.id === id));
      Object.assign(turn, { mark, cursor: after, last: entries.at(-1)?.id ?? turn.last, texts: [...turn.texts, ...texts].slice(-3) });
      // the texts come in their order: another one is this part, however it was read from the screen
      if (!first && texts.length > 0 && !turn.landed) return turn.landed = true;
    }
    if (turn.landed || !turn.words || !turn.texts.some(({ text }) => has(text, turn.words!.text))) return false;
    return turn.landed = true;
  }
}

const letters = (text: string): string => text.normalize("NFC").replace(/^ *(?:```|~~~).*$/gm, "").replace(/[^\p{L}\p{N}]+/gu, "");
/** Whether a text of the record is the one with these words, of which only the beginning may be there: a screen shows an address or a number otherwise. */
export function has(text: string, words: string): boolean {
  const all = letters(text), some = letters(words), parts = words.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return all.startsWith(some.slice(0, 24)) || (some.length > all.length * 0.8 && all.length > some.length * 0.8 && parts.filter((part) => all.includes(part)).length > parts.length * 0.9);
}

/** The same of another PC, which tells it once for all who look here. */
export class FarWriting implements Source {
  #followed = new Map<string, { changed: Set<() => void>; told: Told; stream: Stream }>();

  constructor(private readonly ask: (path: string, signal: AbortSignal) => Promise<Response>) {}

  follow(pane: string, changed: () => void): () => void {
    const followed = this.#followed.get(pane) ?? { changed: new Set(), told: NOTHING, stream: new Stream((signal) => this.ask(`/v1/panes/${encodeURIComponent(pane)}/writing`, signal), { event: (said) => hear(said), end: (answer) => { if (answer?.status === 404) followed.stream.close(); } }) };
    const hear = (said: unknown): void => {
      const event = Written.safeParse(said);
      if (!event.success) return;
      followed.told = heard(followed.told, event.data);
      for (const one of followed.changed) one();
    };
    followed.changed.add(changed);
    this.#followed.set(pane, followed);
    return () => {
      if (!followed.changed.delete(changed) || followed.changed.size > 0) return;
      followed.stream.close();
      if (this.#followed.get(pane) === followed) this.#followed.delete(pane);
    };
  }

  now(pane: string): Told { return this.#followed.get(pane)?.told ?? NOTHING; }
}

const heard = (before: Told, { conversation, after, keep, text }: Event): Told => ({ conversation, after, text: before.text.slice(0, keep) + text });

/** Tells one reader what it does not have yet, whenever that is asked for. */
export function telling(source: Source, pane: string, pc?: string): () => Event {
  let told = "";
  return () => {
    const { text, ...where } = source.now(pane);
    let keep = 0;
    while (keep < text.length && text[keep] === told[keep]) keep++;
    told = text;
    return { type: "writing", ...pc === undefined ? {} : { pc }, pane, ...where, keep, text: text.slice(keep) };
  };
}
