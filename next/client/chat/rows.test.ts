import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import type { Sent } from "../outbox.ts";
import type { ChatView } from "./reader.ts";
import { entryOf, rowsOf, shown } from "./rows.ts";

const entry = (id: string, at: number, more: object): Entry => ({ id, at, files: [], name: "Bash", summary: "", ok: true, detail: true, text: id, ...more }) as unknown as Entry;

it("counts a turn that another session began from there, and not one that a task spoke into", () => {
  const rows = rowsOf([
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("task", 5_000, { type: "note", of: "task" }), entry("t2", 9_000, { type: "tool" }), entry("done", 11_000, { type: "text" }),
    entry("session", 3_600_000, { type: "note", of: "session" }), entry("t3", 3_601_000, { type: "tool" }), entry("read", 3_605_000, { type: "text" }),
  ], [], { resting: true, thinking: false });
  expect(rows.flatMap((row) => row.kind === "work" ? [row.took] : [])).toEqual([null, 10_999, 5_000]);
  expect(rows.flatMap((row) => row.kind === "entry" && row.begins ? [row.id] : [])).toEqual(["session"]);
});

const viewOf = (entries: Entry[], more: Partial<ChatView> = {}): ChatView => ({ from: "record", conversation: "a", entries, before: null, after: null, ...more }) as ChatView;

it("shows no word of a conversation that /clear has emptied, and one that nobody has answered yet stays", () => {
  const said = (request: string, text: string, after: string | null): Sent => ({ request, address: "", pane: "p", made: 1, settled: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: after, after } }) as Sent;
  const first = said("1", "count the bolts", null), clear = said("2", "/clear", "answer"), next = said("3", "count the nuts", null);
  const left = (...sent: Sent[]): string[] => shown(sent, viewOf([]), true, 2).map(({ request }) => request);
  expect(left(first)).toEqual(["1"]);
  expect(left(first, clear)).toEqual([]);
  expect(left(first, clear, next)).toEqual(["3"]);
  // said while the agent was still starting, and its screen stood there
  expect(left(said("4", "count the bolts", "terminal"))).toEqual(["4"]);
});

it("keeps a message in sight until the record has it, and never brings one back from before what is here", () => {
  const sent = (request: string, text: string, after: string | null, more: Partial<Sent> = {}): Sent => ({ request, address: "", pane: "p", made: 100, settled: 100, state: "delivered", what: { kind: "message", text, files: [], conversation: "a", after }, ...more });
  const said = (id: string, text: string): Entry => entry(id, 90, { type: "user", text }), one = entry("one", 90, { type: "text" });
  const left = (item: Sent, entries: Entry[], more: Partial<ChatView> = {}): boolean => shown([item], viewOf(entries, more), false, 101).length === 1;
  // it works on, and may come to it yet
  expect(left(sent("1", "Fix it", "one"), [one])).toBe(true);
  expect(left(sent("1", "Fix it", "one"), [one, said("two", "Fix it")])).toBe(false);
  // where it was written stands further up, or in another conversation: the first of all goes by its time
  expect(left(sent("1", "Fix it", "zero"), [one])).toBe(false);
  expect([left(sent("1", "Fix it", null, { made: 80 }), [one]), left(sent("1", "Fix it", null), [one]), left(sent("1", "Fix it", "terminal"), [one])]).toEqual([false, true, true]);
  // the record had it, and it was taken back there or is no longer in sight
  expect(left(sent("1", "Fix it", "one", { entry: "two" }), [one])).toBe(false);
  // what went wrong stays, and so does what is said to a program whose record is not found
  expect(left(sent("1", "Fix it", "zero", { state: "unclear" }), [one])).toBe(true);
  expect(left(sent("1", "Fix it", "zero"), [entry("terminal", 0, { type: "text", at: null })], { from: "screen", conversation: null })).toBe(true);
  // of two alike the first one took the first entry
  const both = [sent("1", "And this", "one", { entry: "two" }), sent("2", "And this", "one")];
  expect(entryOf(both[1]!, viewOf([one, said("two", "And this")]), both)).toBeUndefined();
  expect(entryOf(both[1]!, viewOf([one, said("two", "And this"), said("three", "And this")]), both)?.id).toBe("three");
});
