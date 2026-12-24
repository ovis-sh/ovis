import { Chat, Detail, Entry, known, type Runs } from "../../protocol/v1.ts";
import { fetch } from "../way.ts";
import { keep, kept, keptUnder } from "../kept.ts";
import { within } from "../outbox.ts";
import { askedAhead, chatAt } from "./ahead.ts";
import type { Words } from "../writing.ts";

/** What is known of a pane's conversation. */
export interface ChatView {
  from: "record" | "screen";
  conversation: string | null;
  /** Oldest first. */
  entries: readonly Entry[];
  /** Where older ones end; null at the beginning. */
  before: string | null;
  after: string | null;
  /** What the program runs, as far as anything said it. */
  runs?: Runs | undefined;
  /** Names the program whose model can be changed. */
  program?: string | undefined;
  /** What the agent writes now, as the entry it will be. */
  writing?: Extract<Entry, { type: "text" }> | undefined;
}

/** So many entries of so many chats are kept on the device. */
const KEPT_ENTRIES = 50, KEPT_CHATS = 20;
/** One question to the PC may hold up the next so long. */
const PATIENCE_MS = 20_000;
/** And so long what was asked for ahead of all of them (ahead.ts). */
const AHEAD_MS = 2_000;

/** The conversation in one pane, read from what the device kept and then from the PC. */
export class ChatReader {
  #view: ChatView | null = null;
  #failed = false;
  /** The last thing asked of the PC: one at a time, or an older page and the news could cross. */
  #last: Promise<unknown> = Promise.resolve();
  #changed = new Set<() => void>();
  /** What the PC said last of what its agent writes, and the last of it that had its place in this view. */
  #said: Words | undefined;
  #placed: Words | undefined;
  /** By its id, the name under which an entry was seen while it was written: on the screen it stays the same one. */
  readonly names = new Map<string, string>();
  readonly #at: string;

  constructor(private readonly address: string, private readonly pane: string) {
    this.#at = chatAt(address, pane);
    const before = kept<{ view: ChatView }>(this.#key).then((before) => { if (before && !this.#view) this.#show({ ...before.view, entries: known(Entry, before.view.entries) }); }).catch(() => {});
    const ahead = askedAhead(this.#at);
    if (!ahead) return;
    let over = false;
    // what the device kept has more, and is only carried on
    const early = Promise.all([ahead, before]).then(([said]) => { const chat = Chat.safeParse(said).data; if (chat && !over && !this.#view) this.#show(this.#anew({ ...chat, entries: known(Entry, chat.entries) })); });
    // the first reading brings what was said since, and waits for this, but not on a line that was cut meanwhile
    this.#last = Promise.race([early, new Promise((done) => { setTimeout(done, AHEAD_MS); })]).then(() => { over = true; });
  }

  /** The conversation; null until something of it is known. */
  readonly view = (): ChatView | null => this.#view;
  readonly failed = (): boolean => this.#failed;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Where a message written now belongs: in this conversation, after its newest entry. */
  end(): { conversation: string | null; after: string | null } { return { conversation: this.#view?.conversation ?? null, after: this.#view?.entries.at(-1)?.id ?? null }; }

  /** The agent writes something else now, or nothing any more. */
  readonly hear = (words: Words): void => {
    const view = this.#view, asked = this.#said?.after;
    this.#said = words;
    if (!view) return;
    // the record has come further than this view: what was written may be in it, and gives its place to that and not to nothing
    const behind = words.text ? words.conversation === view.conversation && !this.#has(words) : view.writing !== undefined;
    if (!behind) this.#show(view); else if (!words.text || words.after !== asked) void this.read();
  };

  #has({ after }: Words): boolean { return after === null || this.#view!.entries.some(({ id }) => id === after); }

  /** Its words stand after the entry that was the newest when the PC told them, until a text comes after that: they are in it. */
  #writing(): ChatView["writing"] {
    const { conversation, entries, writing } = this.#view!;
    const text = ({ after }: Words): Entry | undefined => entries.slice(entries.findIndex(({ id }) => id === after) + 1).find(({ type }) => type === "text");
    const landed = this.#placed && text(this.#placed);
    if (landed && writing) this.names.set(landed.id, writing.id);
    if (this.#said && this.#has(this.#said)) this.#placed = this.#said;
    const now = this.#placed;
    if (!now?.text || now.conversation !== conversation || text(now)) return undefined;
    return writing && !landed ? { ...writing, text: now.text } : { type: "text", id: `writing ${this.names.size}`, at: null, text: now.text };
  }

  /** Reads what is new. */
  read(): Promise<void> {
    return this.#turn(async () => {
      const now = this.#view;
      let chat = await this.#ask(now?.conversation && now.after !== null ? { conversation: now.conversation, after: now.after } : {});
      // another program goes on with the same conversation: what the last one ran says nothing of it
      if (!chat.fresh && chat.program !== now?.program) chat = { ...await this.#ask({}), fresh: true };
      this.#show(chat.fresh || !now ? this.#anew(chat)
        : { ...now, entries: joined(now.entries, chat.entries), after: chat.after, runs: { ...now.runs, ...chat.runs }, program: chat.program });
      await this.#keep();
    });
  }

  /** Reads the page before the oldest entry. */
  older(): Promise<void> {
    return this.#turn(async () => {
      const now = this.#view;
      if (!now?.conversation || now.before === null) return;
      const chat = await this.#ask({ conversation: now.conversation, before: now.before });
      // the pane went on to another conversation meanwhile
      if (chat.fresh) { this.#show(this.#anew(chat)); return this.#keep(); }
      const have = new Set(now.entries.map(({ id }) => id));
      this.#show({ ...now, entries: [...chat.entries.filter(({ id }) => !have.has(id)), ...now.entries], before: chat.before });
    });
  }

  /** All of an entry that shows only its summary. */
  readonly detail = async (entry: string): Promise<string> => {
    const answer = await fetch(`${this.#at}/${encodeURIComponent(entry)}?${new URLSearchParams({ conversation: this.#view?.conversation ?? "" })}`, { signal: within(PATIENCE_MS) });
    if (!answer.ok) throw new Error(`${answer.status}`);
    return Detail.parse(await answer.json()).text;
  };

  #anew({ from, conversation, entries, before, after, runs, program }: Chat): ChatView {
    // a terminal does not always show what the program runs
    const same = program && this.#view?.program === program && this.#view.conversation === conversation ? this.#view.runs : undefined;
    return { from, conversation, entries, before, after, runs: { ...same, ...runs }, program };
  }

  get #key(): string { return `chat:${this.address}|${this.pane}`; }

  #turn(ask: () => Promise<void>): Promise<void> {
    const turn = this.#last.then(ask).catch((error: unknown) => { console.warn(error); this.#fail(true); });
    this.#last = turn;
    return turn;
  }

  async #ask(from: Record<string, string>): Promise<Chat> {
    const answer = await fetch(`${this.#at}?${new URLSearchParams(from)}`, { signal: within(PATIENCE_MS) });
    if (!answer.ok) throw new Error(`The chat answered ${answer.status}`);
    const chat = Chat.parse(await answer.json());
    this.#fail(false);
    return { ...chat, entries: known(Entry, chat.entries) };
  }

  #show(view: ChatView): void {
    this.#view = view;
    const writing = this.#writing();
    if (writing?.text !== view.writing?.text || writing?.id !== view.writing?.id) this.#view = { ...view, writing };
    this.#tell();
  }

  #fail(failed: boolean): void {
    if (failed === this.#failed) return;
    this.#failed = failed;
    this.#tell();
  }

  #tell(): void { for (const changed of this.#changed) changed(); }

  async #keep(): Promise<void> {
    const { entries, writing: _, ...rest } = this.#view!;
    // cut short, what stands before the kept ones is not known: without `after` the next visit reads the newest page
    const whole = entries.length <= KEPT_ENTRIES;
    await keep(this.#key, { at: Date.now(), view: { ...rest, entries: entries.slice(-KEPT_ENTRIES), ...whole ? {} : { before: null, after: null } } });
    const all = await keptUnder<{ at: number }>("chat:").catch(() => []);
    for (const [key] of [...all].sort(([, a], [, b]) => b.at - a.at).slice(KEPT_CHATS)) void keep(`chat:${key}`, undefined);
  }
}

/** `now` and what came since: an entry with a known id takes the place of that one. */
function joined(now: readonly Entry[], news: readonly Entry[]): Entry[] {
  const fresh = new Map(news.map((entry) => [entry.id, entry]));
  const kept = now.map((entry) => { const newer = fresh.get(entry.id); fresh.delete(entry.id); return newer ?? entry; });
  return [...kept, ...fresh.values()];
}
