import type { Picture } from "../agents/agent.ts";
import type { AskedChat, AskedLeft, Told } from "../wire/read-file.ts";
import type { Chat, Detail } from "../wire/v1.ts";
import type { From } from "./chats.ts";
import { OVIS } from "./files-there.ts";
import type { Runtime } from "./runtime.ts";

/** Where no Ovis can answer, the next one asks again after so long. */
const NONE_MS = 30_000;
/** A chat is a page of JSON, and a picture some MB: more than this is neither. */
const MOST = 64_000_000;
/** Once a terminal stands still for so long, all that it showed is in the record. */
const REST_MS = 2_500;

type Wanted = Omit<AskedChat, "skip">;
interface Answer { status: number; type: string; bytes: Buffer; clock?: number | undefined }
const unread = (): Error => new Error("The Ovis on that machine did not read it");

/** What is known of a pane there. */
interface Known {
  /** Which of all that was asked was answered last. */
  answered: number;
  /** And which of it failed last. */
  failed: number;
  /** What was shown of it last is a record there, also one without a name yet, and not the terminal. */
  record?: boolean;
  /** The conversation that was read last, and since when the terminal shows the same. `still`: that chat without its entries, for while nothing answers. */
  read?: { conversation: string; still: Chat; /** By so much the clock here is ahead of the one there, where that is told. */ ahead: number | undefined; shows: string; since: number } | undefined;
  /** After it could not be read, when it is worth another try, and how often that time came: the terminal may show nothing new by then. */
  again?: { at: number | null; times: number };
}

/**
 * What is said on a machine that herdr-core reaches, as the Ovis that runs there reads it. The records stay there: nothing
 * of them is kept here, and only what somebody looks at comes over.
 */
export class ChatsThere {
  #none = 0;
  #asked = 0;
  readonly #known = new Map<string, Known>();
  readonly #asking = new Map<string, Promise<Answer | null>>();
  constructor(private readonly exec: NonNullable<Runtime["exec"]>) {}

  /** The chat of the pane, or null where nobody there knows more than the terminal shows. */
  async chat(pane: string, from: Omit<From, "once">): Promise<Chat | null> {
    const order = ++this.#asked;
    let chat: Chat | null;
    try {
      chat = await this.read(pane, { ...from });
      if (from.before !== undefined && chat?.from !== "record") throw unread();
    } catch (error) {
      const known = this.#of(pane);
      known.failed = Math.max(known.failed, order);
      this.#tryAgain(known, Date.now() + NONE_MS);
      // a line that fails for a moment changes nothing of what somebody has there, nor of what waits beside it
      if (known.read && known.read.conversation === from.conversation && from.after !== undefined) {
        const { still, ahead } = known.read;
        return { ...still, after: from.after, ...ahead !== undefined && { clock: Date.now() - ahead } };
      }
      // the terminal is no page before another one, nor what comes after one that somebody still has: it would take the place of the whole chat
      if (from.before !== undefined || (from.conversation && from.after !== undefined)) throw error;
      if (order > known.answered) known.record = false;
      return null;
    }
    const known = this.#of(pane);
    // what was asked for before one that failed does not say that it can be read again
    if (order > known.failed) this.#tryAgain(known, Date.now() - this.#none < NONE_MS ? this.#none + NONE_MS : null);
    // one that was asked for later may have come first, and knows more
    const newest = order > known.answered;
    if (newest) Object.assign(known, { answered: order, record: chat?.from === "record" });
    if (chat?.from !== "record") { if (newest) known.read = undefined; return null; }
    // what its program can be asked is asked there alone, and what "Send now" goes by is read there alone
    const { program: _program, now: _now, ...told } = chat;
    if (newest && chat.conversation !== null) known.read = { shows: "", since: Date.now(), ...known.read, conversation: chat.conversation, still: { ...told, clock: undefined, entries: [], before: null, fresh: false }, ahead: told.clock && Date.now() - told.clock };
    return told;
  }

  /** What changes with the chat of a pane whose terminal shows this: that, and once more when it has come to rest. null where none was read. */
  mark(pane: string, shows: string): string | null {
    const read = this.#known.get(pane)?.read;
    if (!read) return null;
    const hash = Bun.hash(shows).toString(36);
    if (hash !== read.shows) Object.assign(read, { shows: hash, since: Date.now() });
    return `${read.conversation}.${hash}${Date.now() - read.since > REST_MS ? ".rest" : ""}${this.tries(pane)}`;
  }

  /** Changes when a pane that could not be read is worth another try. */
  tries(pane: string): string {
    const again = this.#known.get(pane)?.again;
    if (!again) return "";
    if (again.at !== null && Date.now() >= again.at) { again.at = null; again.times += 1; }
    return `.again${again.times}`;
  }

  /** What is known of others than these is dropped. */
  keep(panes: readonly string[]): void { for (const pane of this.#known.keys()) if (!panes.includes(pane)) this.#known.delete(pane); }

  #of(pane: string): Known {
    const known = this.#known.get(pane) ?? { answered: 0, failed: 0 };
    this.#known.set(pane, known);
    return known;
  }

  /** `at`: null where it was read. How often it was tried stays, as a mark that went back would be news too. */
  #tryAgain(known: Known, at: number | null): void { if (known.again || at !== null) known.again = { at, times: known.again?.times ?? 0 }; }

  /** null where no Ovis there can read it, or it has none. It fails where the machine, or its Ovis, does not answer just now. */
  async read(pane: string, asked: Record<string, string | undefined>): Promise<Chat | null> {
    const got = await this.#ask({ pane, query: queryOf(asked) });
    // it answers 404 also for a record that it could not read just now
    if (got && got.status !== 200) throw unread();
    return got && { ...JSON.parse(got.bytes.toString("utf8")) as Chat, ...got.clock !== undefined && { clock: got.clock } };
  }
  async detail(pane: string, entry: string, asked: Record<string, string | undefined>): Promise<Detail | null> { return this.#json<Detail>({ pane, entry, query: queryOf(asked) }); }
  async picture(pane: string, entry: string, n: number, asked: Record<string, string | undefined>): Promise<Picture | null> {
    const got = await this.#ask({ pane, entry, n, query: queryOf(asked) });
    // it becomes one of this origin
    return got?.status === 200 && /^image\/(?:png|jpeg|gif|webp)$/.test(got.type) ? { type: got.type, data: got.bytes.toString("base64") } : null;
  }

  /** Whether somebody may look at a record of that pane: the Ovis there tells whether it is still in it. */
  isRecord(pane: string): boolean { return this.#known.get(pane)?.record === true; }

  /** The word of the Ovis there, which looks anew each time: an answer to somebody else's question is none, nor is one that does not say it. */
  async hasLeft(pane: string, left: AskedLeft): Promise<boolean> {
    const got = await this.#whole({ pane, query: "", left });
    return got?.status !== 200 || (JSON.parse(got.bytes.toString("utf8")) as { left?: unknown }).left !== false;
  }

  async #json<T>(asked: Wanted): Promise<T | null> {
    const got = await this.#ask(asked);
    return got?.status === 200 ? JSON.parse(got.bytes.toString("utf8")) as T : null;
  }

  /** Several windows ask for the same at once. */
  #ask(asked: Wanted): Promise<Answer | null> {
    const key = JSON.stringify(asked), under = this.#asking.get(key);
    if (under) return under;
    const now = this.#whole(asked).finally(() => this.#asking.delete(key));
    this.#asking.set(key, now);
    return now;
  }

  async #whole(asked: Wanted): Promise<Answer | null> {
    if (Date.now() - this.#none < NONE_MS) return null;
    const parts: Buffer[] = [];
    let tag: string | undefined;
    for (let skip = 0; ;) {
      const { code, out, cut } = await this.exec(["/bin/sh", "-c", OVIS, "ovis", "read-chat", ""], JSON.stringify({ ...asked, skip } satisfies AskedChat));
      // there is none, or one that does not know the word
      if ([127, 1, 2].includes(code!)) { this.#none = Date.now(); return null; }
      const end = out.indexOf("\n");
      if (code !== 0 || cut || end < 0) throw unread();
      const told = JSON.parse(out.toString("utf8", 0, end)) as Told, bytes = out.subarray(end + 1);
      if ("off" in told) { this.#none = Date.now(); return null; }
      if (told.status >= 500) throw unread();
      // each part is of an answer of its own, and the chat may have gone on between two: put together they could still be JSON, that nobody wrote
      if (skip > 0 && (tag === undefined || told.headers["etag"] !== tag)) throw new Error("It was changed just now");
      tag = told.headers["etag"];
      parts.push(bytes);
      skip += bytes.length;
      if (skip > MOST || (told.more && bytes.length === 0)) throw new Error("That is too much");
      if (!told.more) return { status: told.status, type: told.headers["content-type"] ?? "", bytes: Buffer.concat(parts), clock: told.clock };
    }
  }
}

const queryOf = (asked: Record<string, string | undefined>): string => new URLSearchParams(Object.entries(asked).filter((one): one is [string, string] => one[1] !== undefined)).toString();
