import type { Records } from "../agents/agent.ts";
import { askProgram } from "../agents/models.ts";
import type { AsideAnswer, AsideQuestion } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Until } from "./index.ts";
import type { Runtime } from "./runtime.ts";

/** Each is a whole agent at work. */
const AT_ONCE = 4;
const PATIENCE_MS = 150_000, PULSE_MS = 3_000;
/** So much of what was said is told where no copy of it can be asked, and so much of what was asked beside it. An argument on Windows has room for 32,000. */
const TOLD_CHARS = 12_000, ANSWER_CHARS = 32_000;

const ASKED = "The user asks a side question (/btw) while the main task may still be running.", RULES = "Answer it briefly and directly from what the conversation knows. You may read files to check, but do not edit files, run commands that change anything, or carry on with the main task.";

/** The questions somebody asks beside a pane's conversation: its agent answers each in a run of its own, while the one in the pane works on. */
export class Asides {
  #now = 0;
  constructor(private readonly runtime: Runtime, private readonly chats: Chats) {}

  /** The answer, once it is there. It ends with the right to ask, and when nobody waits for it any more. */
  ask(pane: string, asked: AsideQuestion, until: Until | undefined): Response {
    const over = new AbortController(), encoder = new TextEncoder(), done = until?.(() => over.abort());
    let pulse: Timer | undefined, heard = true;
    return new Response(new ReadableStream<Uint8Array>({
      start: (stream) => {
        // no proxy takes a silent answer for a dead one
        pulse = setInterval(() => stream.enqueue(encoder.encode(" ")), PULSE_MS);
        void this.#answer(pane, asked, over.signal).catch((): AsideAnswer => ({ failed: "failed" })).then((answer) => {
          clearInterval(pulse);
          done?.();
          if (heard) { stream.enqueue(encoder.encode(JSON.stringify(answer))); stream.close(); }
        });
      },
      cancel: () => { heard = false; clearInterval(pulse); over.abort(); },
    }), { headers: { "content-type": "application/json", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  async #answer(pane: string, { conversation, question, before }: AsideQuestion, signal: AbortSignal): Promise<AsideAnswer> {
    const [{ agent, chat }, { folder }] = await Promise.all([this.chats.find(pane), this.runtime.running(pane)]), aside = agent?.aside;
    if (!aside) return { failed: "unsupported" };
    if (!chat) return { failed: "no_conversation" };
    if (conversation !== null && chat.conversation !== conversation) return { failed: "conversation" };
    if (this.#now >= AT_ONCE) return { failed: "busy" };
    this.#now++;
    let text: string | undefined, failed = false, left: string | undefined;
    const began = Date.now();
    try {
      const words = [
        `${ASKED} ${aside.copies ? "You are a copy of the conversation that is thrown away after the answer: nothing here reaches the main task." : "This is a conversation of its own that is thrown away after the answer; the end of the main one is below."} ${RULES}`,
        aside.copies ? "" : `<main-conversation>\n${await ended(chat.records, chat.record)}\n</main-conversation>`,
        before.length > 0 ? `Asked beside it before:\n${newest(before.map(({ question, answer }) => `Question: ${question}\nAnswer: ${answer}`))}` : "",
        `Side question: ${question}`,
      ].filter(Boolean).join("\n\n");
      const { argv, input = "", folder: at, env = {}, left: keeps } = await aside.run(chat.record, folder, words);
      left = keeps;
      await askProgram(argv, input, (line) => { const said = aside.read(line); text = said?.text ?? text; failed ||= said?.failed === true; left = said?.left ?? left; }, { folder: at, env, ms: PATIENCE_MS, signal, once: true });
    } finally {
      this.#now--;
      if (left !== undefined) void aside.clear?.(left).catch(() => {});
    }
    if (failed || !text?.trim()) return { failed: Date.now() - began >= PATIENCE_MS ? "too_slow" : "failed" };
    text = text.trim();
    return { answer: text.length > ANSWER_CHARS ? `${text.slice(0, ANSWER_CHARS - 2)}\n…` : text, ...!aside.copies && { retold: true } };
  }
}

/** How a conversation ends, in the words of both. */
async function ended(records: Records, record: string): Promise<string> {
  const { entries } = (await records.read(record))!;
  return newest(entries.flatMap((entry) => entry.type === "user" || entry.type === "text" ? [`${entry.type === "user" ? "User" : "Assistant"}: ${entry.text.length > 3_000 ? `${entry.text.slice(0, 3_000)}…` : entry.text}`] : []));
}
/** The last of `parts` that there is room for. */
function newest(parts: readonly string[]): string {
  let room = TOLD_CHARS;
  return parts.slice(parts.findLastIndex((part) => (room -= part.length) < 0) + 1).join("\n\n") || parts.at(-1)?.slice(0, TOLD_CHARS) || "";
}
