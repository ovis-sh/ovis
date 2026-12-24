import type { Press } from "../agents/agent.ts";
import type { Answer, Message, Receipt, Stop } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import { alike, type Look, type Questions } from "./questions.ts";
import type { Receipts, Result } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";

/** How long an answer may take from its first key to its last, and how long a program may take to draw what a key did. */
const ANSWER_MS = 10_000, DRAWN_MS = 1_000, TAKEN_MS = 3_000, LOOK_MS = 30;
/** For an agent whose line for messages cannot be read: how long it gets to take a paste in before Enter. */
const PASTE_MS = 300;
/** For so long after a dialog has come up nothing is typed: Claude passes over keys for its first 150 ms or so, lest somebody answers by accident. */
const FRESH_MS = 400;
/** On a PC so busy that a look takes seconds, time alone says nothing: so many looks it gets in any case. */
const LOOKS = 12;
/** What stops an agent is not pressed again sooner: Hermes quits at a second Ctrl+C within 2 s. */
const AGAIN_MS = 2_000;
/** So many looks in a row the line must be empty before that alone says a command was taken: "/clear" leaves nothing else to see. */
const STAYS_EMPTY = 10;

/** What the line for messages holds, as `Agent.input` tells it; undefined for an agent that cannot tell. */
const line = ({ agent, screen }: Look): "empty" | "draft" | null | undefined => agent?.input?.(screen);

/** What it says, wrapped or not: without blanks, the lines of boxes, and what a terminal draws in its own way. */
const squeezed = (text: string): string => Bun.stripANSI(text).normalize("NFC").replace(/[^\p{L}\p{N}!-~]+/gu, "");
const head = (words: string): string => squeezed(words).slice(0, 40), tail = (words: string): string => squeezed(words).slice(-40);
/** How often the screen shows how a message begins, how it ends, and what agents write in place of a long paste or a picture. */
function shown(screen: string, words: string): number[] {
  const all = squeezed(screen);
  return [all.split(head(words)).length, all.split(tail(words)).length, all.split(/\[(?:paste|image)/i).length];
}
/** Rows that hold the first line of `words` or what stands for it, and those that begin with it after the signs of a prompt. */
function rows(screen: string, words: string): [hold: number, begin: number] {
  const first = squeezed(words.split("\n").find(squeezed) ?? "").slice(0, 10);
  const before = Bun.stripANSI(screen).split("\n").map(squeezed).flatMap((row) => {
    const at = [row.indexOf(first), row.search(/\[(?:paste|image)/i)].filter((found) => found >= 0);
    return at.length ? [row.slice(0, Math.min(...at))] : [];
  });
  return [before.length, before.filter((row) => !/[\p{L}\p{N}]/u.test(row)).length];
}
const more = (now: readonly number[], before: readonly number[]): boolean => now.some((times, at) => times > before[at]!);
const rests = ({ status }: Look["state"]): boolean => status === "idle" || status === "done";

/** The one that types into the panes: one thing at a time in each, and never without having seen what it types into. */
export class Talk {
  #last = new Map<string, Promise<unknown>>();
  #stopped = new Map<string, number>();

  constructor(private readonly runtime: Runtime, private readonly questions: Questions, private readonly chats: Chats, private readonly receipts: Receipts) {}

  /** `access` ends when the one who asks may type no more: from then on no key goes in for them. */
  answer(pane: string, given: Answer, access?: AbortSignal): Promise<Receipt> {
    return this.#once(pane, given.request, () => this.#answer(pane, given, access));
  }

  /** Into the terminal at once: what works on something else puts it into its own queue. */
  message(pane: string, given: Message, access?: AbortSignal): Promise<Receipt> {
    return this.#once(pane, given.request, () => this.#message(pane, given, access));
  }

  stop(pane: string, { request }: Stop, access?: AbortSignal): Promise<Receipt> {
    return this.#once(pane, request, () => this.#stop(pane, access));
  }

  #once(pane: string, request: string, act: () => Promise<Result>): Promise<Receipt> {
    return this.receipts.once(request, async () => {
      const before = this.#last.get(pane);
      const turn = Promise.withResolvers<void>();
      this.#last.set(pane, turn.promise);
      await before;
      try { return await act(); } finally {
        turn.resolve();
        if (this.#last.get(pane) === turn.promise) this.#last.delete(pane);
      }
    });
  }

  async #answer(pane: string, { question: id, options, text }: Answer, access?: AbortSignal): Promise<Result> {
    let last: { press: Press; at: number } | undefined;
    try {
      for (const end = Date.now() + ANSWER_MS; Date.now() < end; await Bun.sleep(LOOK_MS)) {
        let look = await this.questions.look(pane);
        if (look?.question?.id !== id) look = await this.questions.settled(pane);
        const question = look?.question ?? null;
        // a key of ours may have gone to what stands there now
        if (!look || question?.id !== id) return last ? { result: "unclear" } : { result: "gone", now: question };
        const press = look.agent?.press?.(look.screen, { options, text });
        if (!press) break;
        // not drawn yet. A key that moves is pressed again when nothing came of it; words never are
        if (last && JSON.stringify(last.press) === JSON.stringify(press) && ("text" in press || Date.now() - last.at < DRAWN_MS)) continue;
        if (this.questions.shownFor(id) < FRESH_MS) continue;
        access?.throwIfAborted();
        const still = "last" in press ? this.questions.hand(id) : null;
        last = { press, at: Date.now() };
        await this.runtime.type(pane, "text" in press ? { text: press.text } : { key: press.key });
        if (!still) continue;
        // it is gone, or its like is asked anew. One that only is not drawn over yet stands there while the agent works
        const { seen } = await this.#see(pane, (now) => !now?.question || !alike(now.question, question) || (now.question.id !== still && now.state.status === "blocked"));
        return { result: seen ? "delivered" : "unclear" };
      }
    } catch {
      return last ? { result: "unclear" } : { result: "refused", why: "failed" };
    }
    return last ? { result: "unclear" } : { result: "refused", why: "failed" };
  }

  async #message(pane: string, { conversation, text, files }: Message, access?: AbortSignal): Promise<Result> {
    // each file as its path on a line of its own: that every agent reads
    const said = [text.trimEnd(), ...files].filter(Boolean).join("\n");
    // "@src/a" last leaves the agent's list of files open, and Enter would take one of those
    const words = /(?:^|\s)@\S+$/.test(said) ? `${said} ` : said;
    let typed = false;
    try {
      let before = await this.#look(pane);
      // an agent that draws itself anew has no line for a moment
      if (before && !before.question && line(before) === null) before = (await this.#see(pane, (now) => !now || now.question !== null || line(now) !== null, 1)).look;
      if (before && !before.question && conversation) {
        if (!await this.#isIn(pane, conversation)) return { result: "refused", why: "conversation" };
        // reading the records takes long enough for somebody to type something
        before = await this.#look(pane);
      }
      if (!before) return { result: "refused", why: "no_agent" };
      if (before.question) return { result: "refused", why: "question" };
      const { state, agent } = before, held = line(before);
      if (held === "draft") return { result: "refused", why: "draft" };
      if (held === null || !said) return { result: "refused", why: held === null ? "no_input" : "failed" };

      access?.throwIfAborted();
      typed = true;
      await this.runtime.type(pane, { text: words });
      // Enter only where these words stand in the line: in a dialog that came up meanwhile it would be an answer
      const old = shown(before.screen, words), [held0, began0] = rows(before.screen, words);
      const stands = (now: Look): boolean => {
        const holds = line(now);
        // many lines may fill the terminal, and leave nothing by which the line is known: then the screen ends with them
        if (holds === "draft") {
          // what somebody typed since the last look would go with them: then they stand in a row, but do not begin one
          const [hold, begin] = rows(now.screen, words);
          return !tail(words) || (more(shown(now.screen, words), old) && (hold <= held0 || begin > began0));
        }
        return holds === null ? tail(words) !== "" && squeezed(now.screen).endsWith(tail(words)) : held === undefined;
      };
      if (held === undefined) await Bun.sleep(PASTE_MS);
      if (!(await this.#see(pane, (now) => now !== null && !now.question && stands(now), 1)).seen) return { result: "unclear" };
      // with words in the line nobody goes to another conversation, so one that came up while they went in shows by now
      if (conversation && !await this.#isIn(pane, conversation, words)) return { result: "unclear" };
      await this.#press(pane, state.status === "working" && agent?.queueKey || "enter", access);

      const command = words.startsWith("/");
      let empty = 0;
      const { seen } = await this.#see(pane, (now) => {
        if (!now) return command;
        const left = line(now), { status, mark } = now.state;
        empty = left === "empty" ? empty + 1 : 0;
        if (left === "draft") return false;
        // out of the line is not enough: a program that draws itself anew shows an empty one too. A turn may be over by now
        const began = mark !== state.mark && (status === "working" || (rests(state) && rests(now.state)));
        const queued = agent?.queued ? agent.queued(now.screen) > agent.queued(before.screen) : false;
        if (began || queued || (held && tail(words) && more(shown(now.screen, words), old))) return left !== null || command;
        // a command may leave nothing, or open something in place of the line; what the agent asks there is not its doing
        return command && (left === null ? status !== "blocked" : empty >= STAYS_EMPTY);
      });
      return seen ? { result: "delivered" } : { result: "unclear" };
    } catch {
      return typed ? { result: "unclear" } : { result: "refused", why: "failed" };
    }
  }

  async #stop(pane: string, access?: AbortSignal): Promise<Result> {
    let typed = false;
    try {
      const works = (now: Look | null): boolean => (now?.state.status === "working" && !now.state.background) || now?.state.status === "unknown";
      const keys = ({ agent, screen }: Look): string | null =>
        Date.now() < (this.#stopped.get(pane) ?? 0) + AGAIN_MS ? null : agent?.stop ? agent.stop(screen) : "esc";
      let look = await this.#look(pane);
      // the status may be behind its screen, which then shows no work any more
      if (look && !look.question && works(look) && !keys(look)) look = (await this.#see(pane, (now) => !now || now.question !== null || !works(now) || keys(now) !== null, 1)).look;
      if (!look) return { result: "refused", why: "no_agent" };
      // there the same key says no
      if (look.question) return { result: "refused", why: "question" };
      if (!works(look)) return { result: "delivered" };
      const key = keys(look);
      if (!key) return { result: "refused", why: "failed" };
      access?.throwIfAborted();
      typed = true;
      this.#stopped.set(pane, Date.now());
      await this.#press(pane, key, access);
      // one that has messages in its own queue goes on with the next at once, and nobody can tell whether it stopped
      return { result: (await this.#see(pane, (now) => !works(now))).seen ? "delivered" : "unclear" };
    } catch {
      return typed ? { result: "unclear" } : { result: "refused", why: "failed" };
    }
  }

  /** Whether the terminal shows for certain that the pane is in this conversation, whatever `words` stand in its line. */
  async #isIn(pane: string, conversation: string, words?: string): Promise<boolean> {
    const { chat } = await this.chats.find(pane, words);
    return chat !== null && chat.sure && chat.conversation === conversation;
  }

  /** One key, or two parted by a space. */
  async #press(pane: string, keys: string, access?: AbortSignal): Promise<void> {
    for (const key of keys.split(" ")) {
      access?.throwIfAborted();
      await this.runtime.type(pane, { key });
    }
  }

  /** What is there now. A dialog that was answered just now is gone a moment before the status says so. */
  async #look(pane: string): Promise<Look | null> {
    const look = await this.questions.look(pane);
    return look?.question?.options.length === 0 ? await this.questions.settled(pane) : look;
  }

  /** Looks until the pane shows what is wanted, twice in a row, as a program that draws itself anew shows anything for a moment. */
  async #see(pane: string, wanted: (look: Look | null) => boolean, wantedTimes = 2): Promise<{ seen: boolean; look: Look | null }> {
    for (let looks = 1, times = 0, end = Date.now() + TAKEN_MS; ; looks++) {
      const look = await this.questions.look(pane);
      times = wanted(look) ? times + 1 : 0;
      if (times === wantedTimes) return { seen: true, look };
      if (Date.now() >= end && looks >= LOOKS) return { seen: false, look };
      await Bun.sleep(LOOK_MS);
    }
  }
}
