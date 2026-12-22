import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { queueBoxEmpty, queueBoxHolds } from "./native-queue.ts";

// The live rows of Pi 1.4.0, omp 18.14.0 and OpenCode 2.2.2 during a turn at 60 columns, half a second after the paste
// of each text below (recorded from the real programs on herdr-core 0.1.23, 2026-12-22).
const words = (count: number) => Array.from({ length: count }, (_, i) => i % 7 === 3 ? "한글 단어" : i % 5 === 2 ? "double  space" : `word${i}`).join(" ");
const TEXTS: Record<string, string> = {
  short: "hello queue",
  wrapped: words(30),
  "five lines": "first\n  indented\n\n- item one\n- item two",
  "twenty lines": Array.from({ length: 20 }, (_, i) => `row number ${i + 1}`).join("\n"),
  "one long line": words(150),
  "nine wide lines": Array.from({ length: 9 }, (_, i) => `${i}: ${words(9)}`).join("\n"),
};
const recorded = readFileSync(join(import.meta.dir, "../fixtures/queue-boxes-60.txt"), "utf8").split(/^## /m).slice(1).map((section) => {
  const head = section.slice(0, section.indexOf("\n"));
  const [, agent, label] = /^(\S+) \S+: (.+)$/.exec(head)!;
  return { head, agent: agent!, sent: TEXTS[label!]!, screen: section.slice(head.length + 1).trimEnd() };
});
const rule = "─".repeat(60);
const copilot = (box: string) => [rule, `❯ ${box}`, rule, " ○ Working ctrl+c interrupt · ctrl+enter enqueue     gpt-4o"].join("\n");
const cases = [...recorded,
  { head: "copilot 1.0.127: short", agent: "copilot", sent: "hello queue", screen: copilot("hello queue") },
  { head: "copilot 1.0.127: wrapped", agent: "copilot", sent: "one two three", screen: copilot("one two\n  three") },
];
/** The box's last row that has text, and where that text ends. */
const typedInto = (screen: string, sent: string, typed: string): string => {
  const rows = screen.split("\n"), end = sent.trimEnd().slice(-1);
  const at = rows.findLastIndex((row) => row.endsWith(end) && !/Anthropic$/.test(row) || /(?:lines|chars)\]$|^╰─ 📄 #1$/.test(row));
  rows[at] += typed;
  return rows.join("\n");
};

describe("the box of an agent that queues with a key of its own", () => {
  it.each(cases.map((entry) => [entry.head, entry] as const))("is read as our paste (%s)", (_, { agent, sent, screen }) => {
    expect(queueBoxHolds(agent, screen, sent)).toBe(true);
    expect(queueBoxEmpty(agent, screen)).toBe(false);
  });

  it.each(cases.map((entry) => [entry.head, entry] as const))("is another once a letter is typed after it (%s)", (_, { agent, sent, screen }) => {
    const changed = typedInto(screen, sent, "x");
    expect(changed).not.toBe(screen);
    expect(queueBoxHolds(agent, changed, sent)).toBe(false);
  });

  it.each(cases.filter(({ head }) => head.endsWith(": short")).map((entry) => [entry.head, entry] as const))(
    "is not our paste when it is empty, holds only a part, or is covered (%s)", (_, { agent, sent, screen }) => {
      const empty = screen.replace("hello queue", "").replace(/[ \t]+$/gm, "");
      expect(queueBoxEmpty(agent, empty)).toBe(true);
      expect(queueBoxHolds(agent, empty, sent)).toBe(false);
      expect(queueBoxHolds(agent, screen.replace("hello queue", "queue"), sent)).toBe(false);
      const card = `${screen}\n\n Allow this command?\n › Yes\n   No\n\n enter to confirm`;
      expect(queueBoxHolds(agent, card, sent)).toBe(false);
      expect(queueBoxEmpty(agent, card)).toBe(false);
    });

  it("takes a rule in our own text for text, not for the edge of the box", () => {
    const sent = `above\n${rule}\nbelow`;
    expect(queueBoxHolds("pi", `── ⠙ Working ${rule}\n${sent}\n${rule}\n/tmp\n1.0% / 128k`, sent)).toBe(true);
    expect(queueBoxHolds("copilot", copilot(`above\n  ${rule}\n  below`), sent)).toBe(true);
  });

  it("does not take the end of a short message for the whole of it", () => {
    expect(queueBoxHolds("omp", "  ⎋ Working…\n ⠙ 0s > model > /tmp ▶────\n╰─ two\n   three", "one\ntwo\nthree")).toBe(false);
  });

  it("reads no box in a style it does not know, nor of another agent", () => {
    expect(queueBoxEmpty("omp", " π > model > /tmp ▶────\n❯ ")).toBe(false);
    expect(queueBoxEmpty("gemini", " >   Type your message or @path/to/file")).toBe(false);
  });
});
