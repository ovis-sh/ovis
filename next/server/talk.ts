import type { Press } from "../agents/agent.ts";
import type { Answer, Receipt } from "../protocol/v1.ts";
import { alike, type Look, type Questions } from "./questions.ts";
import type { Receipts, Result } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";

/** How long an answer may take from its first key to its last, and how long a program may take to draw what a key did. */
const ANSWER_MS = 10_000, DRAWN_MS = 1_000, TAKEN_MS = 3_000, LOOK_MS = 30;
/** For so long after a dialog has come up nothing is typed: Claude passes over keys for its first 150 ms or so, lest somebody answers by accident. */
const FRESH_MS = 400;
/** On a PC so busy that a look takes seconds, time alone says nothing: so many looks it gets in any case. */
const LOOKS = 12;

/** The one that types into the panes: one thing at a time in each, and never without having seen what it types into. */
export class Talk {
  #last = new Map<string, Promise<unknown>>();

  constructor(private readonly runtime: Runtime, private readonly questions: Questions, private readonly receipts: Receipts) {}

  /** `access` ends when the one who asks may type no more: from then on no key goes in for them. */
  answer(pane: string, given: Answer, access?: AbortSignal): Promise<Receipt> {
    return this.#once(pane, given.request, () => this.#answer(pane, given, access));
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
