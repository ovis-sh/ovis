import type { Entry, Pane, Writing as Event } from "../protocol/v1.ts";
import { Writing as Written } from "../protocol/v1.ts";
import { Stream } from "../protocol/stream.ts";
import type { Agent, Records, Screen, Written as Words } from "../agents/agent.ts";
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
/** So long words are still told that are written no more: the record gets them only when they are complete. */
const HOLD_MS = 3_000;
/** No record agreed with the terminal: it is asked again after this. */
const AGAIN_MS = 1_000;
/** So long it is looked on for somebody who left, and may be back at once: a long answer cannot be read from its middle. */
const LINGER_MS = 10_000;

interface Watched { changed: Set<() => void>; told: Told; until: number; left: number }
/** What is known of the agent in a pane, from one look to the next. */
interface Turn {
  agent: Agent;
  read(screen: Screen): Words | null;
  screen: Screen;
  asks: boolean;
  words: Words | null;
  /** Its record, how that was, and when it was last looked for, and for which part. */
  chat: { records: Records; record: string } | null;
  mark: string;
  tried: number;
  sought: number | undefined;
  telling: Telling | null;
}
/** The part of an answer that is told, and its record. */
interface Telling {
  /** null once it was gone from the screen: what comes next may be of another conversation. */
  part: number | null;
  conversation: string; records: Records; record: string;
  /** When it was last written. */
  at: number;
  mark: string;
  cursor: string | null;
  /** The texts that the record had of this turn when the part began, and its newest entry of any kind. */
  old: Extract<Entry, { type: "text" }>[];
  last: string | null;
  /** The record has another one now. */
  landed: boolean;
}

/** What the agents write in the chats that somebody looks at, and only while somebody does. */
export class Writing implements Source {
  #watched = new Map<string, Watched>();

  constructor(private readonly runtime: Runtime, private readonly chats: Chats, private readonly list: List) {}

  follow(pane: string, changed: () => void): () => void {
    const watched = this.#watched.get(pane) ?? { changed: new Set(), told: NOTHING, until: 0, left: 0 };
    watched.changed.add(changed);
    if (this.#watched.get(pane) !== watched) {
      this.#watched.set(pane, watched);
      void this.#watch(pane, watched);
    }
    return () => {
      watched.changed.delete(changed);
      watched.left = Date.now();
    };
  }

  now(pane: string): Told { return this.#watched.get(pane)?.told ?? NOTHING; }

  /** Something was typed into it: it may begin to work before the runtime says so. */
  expect(pane: string): void {
    const watched = this.#watched.get(pane);
    if (watched) watched.until = Date.now() + GRACE_MS;
  }

  async #watch(pane: string, watched: Watched): Promise<void> {
    // the list is read only while somebody listens to it
    const listening = this.list.listen(() => {});
    let turn: Turn | undefined, was: Pane["status"] | undefined, seen = Date.now();
    for (; watched.changed.size > 0 || Date.now() < watched.left + LINGER_MS; await Bun.sleep(LOOK_MS)) {
      const { agent: runs, status, background } = this.list.pane(pane) ?? {}, agent = runs && agentOf(runs.id);
      // herdr says for seconds of an agent at work that it does not know what that does, and of some it never does
      if ((status === "working" && !background) || (status !== was && (status === "unknown" || status === "blocked"))) this.expect(pane);
      was = status;
      if (!agent?.writes || Date.now() > watched.until) turn = undefined;
      else if (turn?.agent !== agent) turn = { agent, read: agent.writes(), screen: "", asks: false, words: null, chat: null, mark: "", tried: 0, sought: undefined, telling: null };
      // a pane that ends just now, or a record that is written anew: the next look tells. After a while nobody knows what it writes
      const told = turn ? await this.#look(pane, turn).catch(() => Date.now() - seen > HOLD_MS ? { ...watched.told, text: "" } : null) : { ...watched.told, text: "" };
      if (told) seen = Date.now();
      if (!told || (told.text === watched.told.text && (!told.text || told.conversation === watched.told.conversation))) continue;
      watched.told = told;
      for (const changed of watched.changed) changed();
    }
    this.#watched.delete(pane);
    (await listening)();
  }

  async #look(pane: string, turn: Turn): Promise<Told> {
    const screen = await this.runtime.screen(pane), now = Date.now();
    if (screen !== turn.screen) {
      if (this.list.pane(pane)?.status === "unknown") this.expect(pane);
      const asks = Boolean(turn.agent.question?.(screen));
      if (asks && !turn.asks) {
        // the list looks once a second, and only where the runtime says that somebody has to answer
        this.list.expect(pane);
        void this.list.news();
      }
      Object.assign(turn, { screen, asks, words: turn.read(screen) });
    }
    const { words } = turn;
    if (!words) turn.sought = undefined;
    if (!words && turn.telling) turn.telling.part = null;
    if ((!turn.chat || (words && words.part !== turn.telling?.part)) && (words?.part !== turn.sought || now - turn.tried >= AGAIN_MS)) {
      const { chat } = await this.chats.find(pane);
      Object.assign(turn, { chat, tried: now, sought: words?.part });
      // what stays in its conversation though nothing on the screen is of that may show the words of a helper
      if (words && chat?.agrees) turn.telling = { part: words.part, conversation: chat.conversation, records: chat.records, record: chat.record, at: now, mark: "", cursor: null, old: [], last: null, landed: false };
    }
    const mark = await turn.chat?.records.mark(turn.chat.record) ?? "";
    // whoever looks is told at once that the record has more, and not at the list's next reading
    if (mark !== turn.mark) void this.list.news();
    turn.mark = mark;
    const { telling } = turn, before = this.now(pane);
    if (!telling) return { ...before, text: "" };
    const own = words?.part === telling.part ? words : null;
    if (own && !own.over) telling.at = now;
    await this.#record(telling);
    const over = telling.landed || now - telling.at > HOLD_MS || (own && telling.old.some(({ text }) => same(text, own.text)));
    return { conversation: telling.conversation, after: telling.last, text: over ? "" : own?.text ?? before.text };
  }

  /** Reads what is new in the record. */
  async #record(telling: Telling): Promise<void> {
    const { records, record, cursor, old } = telling, mark = await records.mark(record);
    if (mark === telling.mark) return;
    const { entries, after } = (cursor === null ? null : await records.read(record, { after: cursor })) ?? (await records.read(record))!;
    // those before a message are of an earlier turn
    const texts = entries.slice(entries.findLastIndex(({ type }) => type === "user") + 1).filter((entry) => entry.type === "text");
    if (cursor === null) telling.old = texts;
    // the texts come in their order: another one is this part, however it was read from the screen
    else if (texts.some(({ id }) => !old.some((known) => known.id === id))) telling.landed = true;
    Object.assign(telling, { mark, cursor: after, last: entries.at(-1)?.id ?? telling.last });
  }
}

const letters = (text: string): string => text.normalize("NFC").replace(/^ *(?:```|~~~).*$/gm, "").replace(/[^\p{L}\p{N}]+/gu, "");
/** Whether a text of the record is the one with these words: a screen shows an address or a number otherwise. */
export function same(text: string, words: string): boolean {
  const all = letters(text), some = letters(words), parts = words.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return all === some || (some.length > all.length * 0.8 && all.length > some.length * 0.8 && parts.filter((part) => all.includes(part)).length > parts.length * 0.9);
}

/** The same of another PC, which tells it once for all who look here. */
export class FarWriting implements Source {
  #followed = new Map<string, { changed: Set<() => void>; told: Told; stream: Stream; gone: Timer | undefined }>();

  constructor(private readonly ask: (path: string, signal: AbortSignal) => Promise<Response>) {}

  follow(pane: string, changed: () => void): () => void {
    const tell = (told: Told): void => {
      clearTimeout(followed.gone);
      followed.gone = undefined;
      followed.told = told;
      for (const one of followed.changed) one();
    };
    const followed = this.#followed.get(pane) ?? { changed: new Set(), told: NOTHING, gone: undefined, stream: new Stream((signal) => this.ask(`/v1/panes/${encodeURIComponent(pane)}/writing`, signal), {
      event: (said) => { const event = Written.safeParse(said).data; if (event) tell(heard(followed.told, event)); },
      end: (answer) => {
        // one with an older Ovis: whoever looks next asks again
        if (answer?.status === 404) { followed.stream.close(); if (this.#followed.get(pane) === followed) this.#followed.delete(pane); }
        // it mostly goes on at once; of a PC that is off nobody knows what it writes
        followed.gone ??= setTimeout(() => tell({ ...followed.told, text: "" }), HOLD_MS);
      },
    }) };
    followed.changed.add(changed);
    this.#followed.set(pane, followed);
    return () => {
      if (!followed.changed.delete(changed) || followed.changed.size > 0) return;
      followed.stream.close();
      clearTimeout(followed.gone);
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
