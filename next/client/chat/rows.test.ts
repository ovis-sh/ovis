import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import type { Sent } from "../outbox.ts";
import type { ChatView } from "./reader.ts";
import { found, isAbove, isMissing, MANY, rowsOf, shown, spent } from "./rows.ts";

const entry = (id: string, at: number, more: object): Entry => ({ id, at, files: [], name: "Bash", summary: "", ok: true, detail: true, text: id, ...more }) as unknown as Entry;

it("counts a turn that another session began from there, and not one that a task spoke into", () => {
  const rows = rowsOf([
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("handed over", 4_000, { type: "text", update: true }), entry("task", 5_000, { type: "note", of: "task" }), entry("t2", 9_000, { type: "tool" }), entry("done", 11_000, { type: "text" }), entry("changed", 11_000, { type: "files" }),
    entry("session", 3_600_000, { type: "note", of: "session" }), entry("t3", 3_601_000, { type: "tool" }), entry("read", 3_605_000, { type: "text" }),
  ], [], { resting: true, thinking: false });
  expect(rows.flatMap((row) => row.kind === "work" ? [row.took] : [])).toEqual([null, 10_999, 5_000]);
  expect(rows.flatMap((row) => row.kind === "entry" && row.begins ? [row.id] : [])).toEqual(["session"]);
});

it("does not sum up a turn whose beginning is not here", () => {
  const sums = (begun: boolean): (string | number | null)[] => rowsOf([entry("t1", 1_000, { type: "tool" }), entry("half", 5_000, { type: "text" }), entry("next", 9_000, { type: "user" }), entry("whole", 11_000, { type: "text" })], [], { resting: true, thinking: false, begun }).flatMap((row): (string | number | null)[] => row.kind === "foot" ? [row.text] : row.kind === "work" ? [row.took] : []);
  expect(sums(false)).toEqual([null, "whole"]);
  expect(sums(true)).toEqual([4_000, "half", "whole"]);
});

const viewOf = (entries: Entry[], more: Partial<ChatView> = {}): ChatView => ({ from: "record", conversation: "a", entries, before: null, after: null, ...more }) as ChatView;

it("shows what was sent until the record has it, and not where another conversation has it", () => {
  const sent = (request: string, conversation: string, after: string, state = "delivered"): Sent => ({ request, state, settled: Date.now(), what: { kind: "message", text: "Go on", files: [], conversation, after } }) as unknown as Sent;
  const all = [sent("old", "a", "a9"), sent("new", "b", "b1")], here = [entry("b1", 1, { type: "text" })];
  const left = (sent: Sent[], entries: Entry[]): string[] => shown(sent, viewOf(entries, { conversation: "b" }), false).map(({ request }) => request);
  expect(left(all, here)).toEqual(["new"]);
  expect(left(all, [...here, entry("b2", 2, { type: "user", text: "Go on" })])).toEqual([]);
  // twice the same words are two messages, and one that was refused is told wherever it is
  expect(left([...all, sent("again", "b", "b1")], [...here, entry("b2", 2, { type: "user", text: "Go on" })])).toEqual(["again"]);
  expect(left([sent("no", "a", "a9", "refused")], here)).toEqual(["no"]);
});

it("shows no word of a conversation that /clear has emptied, and one that nobody has answered yet stays", () => {
  const said = (request: string, text: string, after: string | null): Sent => ({ request, address: "", pane: "p", made: 1, settled: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: after, after } }) as Sent;
  const first = said("1", "count the bolts", null), clear = said("2", "/clear", "answer"), next = said("3", "count the nuts", null);
  const left = (...sent: Sent[]): string[] => shown(sent, viewOf([], { conversation: null }), true, 2).map(({ request }) => request);
  expect(left(first)).toEqual(["1"]);
  expect(left(first, clear)).toEqual([]);
  expect(left(first, clear, next)).toEqual(["3"]);
  // the empty one has another name by now, and the agent is at work
  expect(shown([first, clear, { ...next, what: { ...next.what, conversation: "b" } } as Sent], viewOf([], { conversation: "c" }), false, 2).map(({ request }) => request)).toEqual(["1", "3"]);
  // said while the agent was still starting, and its screen stood there
  expect(left(said("4", "count the bolts", "terminal"))).toEqual(["4"]);
});

const sent = (request: string, text: string, after: string | null, more: Partial<Sent> = {}, conversation: string | null = "a"): Sent => ({ request, address: "", pane: "p", made: 100, settled: 100, state: "delivered", what: { kind: "message", text, files: [], conversation, after }, ...more });
const said = (id: string, text: string, at = 90): Entry => entry(id, at, { type: "user", text }), one = entry("one", 90, { type: "text" });
/** Which of them the chat still shows, while the agent works. */
const left = (items: Sent[], entries: Entry[], more: Partial<ChatView> = {}, now = 101): string[] => shown(items, viewOf(entries, more), false, now).map(({ request }) => request);

it("keeps a message in sight until the record has it, and never brings one back from before what is here", () => {
  // it works on, and may come to it yet
  expect(left([sent("1", "Fix it", "one")], [one])).toEqual(["1"]);
  expect(left([sent("1", "Fix it", "one")], [one, said("two", "Fix it")])).toEqual([]);
  // the record had it, and it was taken back there or is no longer in sight
  expect(left([sent("1", "Fix it", "one", { entry: "a two" })], [one])).toEqual([]);
  // where it was written stands further up: what is there tells more, unless all of it is older
  const above = sent("1", "Fix it", "zero"), more = { before: "9" };
  expect([left([above], [one], more), isAbove(above, viewOf([one], more)), isAbove(above, viewOf([one])), isAbove({ ...above, made: 3_600_000 }, viewOf([one], more))]).toEqual([[], true, false, false]);
  expect(left([{ ...above, state: "unclear" }], [one, said("two", "Fix it")], more)).toEqual(["1"]);
  // the first of all goes by its time
  expect(left([sent("1", "Fix it", null, { made: 80 }), sent("2", "Fix it", null), sent("3", "Fix it", "terminal")], [one])).toEqual(["2", "3"]);
  // a program whose record is not found shows itself what was said to it
  const screen = [entry("terminal", 0, { type: "text", at: null })];
  expect([101, 30_000].map((now) => left([sent("1", "Fix it", "zero"), sent("2", "And this", "zero", { state: "unclear" })], screen, { from: "screen", conversation: null }, now))).toEqual([["1", "2"], ["2"]]);
});

it("takes no entry for two messages, and none for one that was written elsewhere", () => {
  const twice = [one, said("two", "Go on")];
  expect([...found([sent("1", "Go on", "one"), sent("2", "Go on", "one")], viewOf(twice))]).toEqual([["1", "a two"]]);
  // one from further up, one that may not have arrived and one of another conversation leave it to the one that was said here
  for (const other of [sent("1", "Go on", "zero"), sent("1", "Go on", "one", { state: "unclear" }), sent("1", "Go on", "one", {}, "b")]) {
    for (const state of ["delivered", "sending"] as const) expect([...found([other, sent("2", "Go on", "one", { state })], viewOf(twice, { before: "9" }))]).toEqual([["2", "a two"]]);
  }
  // written before the chat was there: not what was said long before, and the later of two has the later entry
  expect([...found([sent("1", "Go on", null, { made: 3_600_000, state: "unclear" })], viewOf(twice))]).toEqual([]);
  expect([...found([sent("1", "Go on", null, { made: 80 }), sent("2", "Go on", null)], viewOf(twice))]).toEqual([["2", "a two"]]);
  // two conversations begin alike: `two` was another message there
  expect(left([sent("1", "Fix A", "one", { entry: "b two" }, "b"), sent("2", "Fix B", "one")], [one, said("two", "Fix B")])).toEqual([]);
});

it("is done with a command that no record has once the agent rests, or comes to what was sent after it", () => {
  const command = sent("1", "/compact", "one"), next = sent("2", "Go on", "one"), done = (items: Sent[], resting: boolean, now: number, entries = [one]): string[] => [...spent(items, viewOf(entries), resting, now)];
  expect([done([command], false, 60_000), done([command], true, 101), done([command], true, 60_000)]).toEqual([[], [], ["1"]]);
  expect([done([command, next], false, 101), done([command, next], false, 101, [one, said("two", "Go on")])]).toEqual([[], ["1"]]);
  // of words it is not known yet that they are lost
  expect(done([sent("1", "And this", "one"), next], false, 101, [one, said("two", "Go on")])).toEqual([]);
  // Claude writes "! ls" for it
  expect([...found([sent("1", "!ls", "one")], viewOf([one, said("two", "! ls")]))]).toEqual([["1", "a two"]]);
});

it("calls a message missing only where the record goes on without it, and keeps it until that is told", () => {
  const gone = sent("1", "Fix it", "one"), next = sent("2", "And this", "one", { entry: "a two" }), three = entry("three", 95, { type: "text" });
  const missing = (item: Sent, entries: Entry[], more: Partial<ChatView> = {}): boolean => isMissing(item, viewOf(entries, more), [item, next], found([item, next], viewOf(entries, more)));
  const file = (item: Sent): Sent => ({ ...item, what: { ...item.what, files: [{ name: "a.png", file: new Blob() }] } }) as Sent;
  expect([missing(gone, [one]), missing(gone, [one, said("two", "And this"), three]), missing(sent("3", "/etc/hosts is empty", "one"), [one]), missing(sent("3", "네", "one"), [one])]).toEqual([true, true, true, true]);
  // it is there, or may be: in other words, joined to another, further up, in another conversation, or where no record is found
  expect(missing(gone, [one, said("two", "Fix it")])).toBe(false);
  expect(missing(gone, [one, said("four", "Fix it, as they write it")])).toBe(false);
  expect(missing(gone, [one, said("two", "And this /shop/a.png Fix it")])).toBe(false);
  expect([missing(gone, [three]), missing(sent("3", "Fix it", null), [one], { before: "9" }), missing(gone, [one], { conversation: "b" }), missing(gone, [one], { from: "screen" })]).toEqual([false, false, false, false]);
  // the first one of all: a conversation without a word may be the next one
  expect([missing(sent("3", "Fix it", null, {}, null), [], { conversation: null }), missing(sent("3", "Fix it", null), [])]).toEqual([false, false]);
  // what the other one has in it is that one's
  expect([missing(sent("3", "And", "one"), [one, said("two", "And this")]), missing(file(sent("3", "", "one")), [one, said("two", "And this")])]).toEqual([true, true]);
  // of two alike only the first one came; and one that was told missing may come after all
  expect(missing(sent("3", "And this", "one"), [one, said("two", "And this")])).toBe(true);
  expect([...found([{ ...gone, state: "missing" }], viewOf([one, said("five", "Fix it")]))]).toEqual([["1", "a five"]]);
  // it was there, and somebody took it back
  expect(missing({ ...gone, entry: "a two" }, [one])).toBe(false);
  // what leaves nothing there
  for (const text of ["/compact", "/skill:x now", "!ls", "$ 1 + 1", "$$ 2", "<skill name", ".", "c "]) expect([text, missing(sent("3", text, "one"), [one])]).toEqual([text, false]);
  const later = 60_000, done = (item: Sent, entries = [one]): number => spent([item], viewOf(entries), true, later).size;
  expect([done(gone), done(sent("3", "/compact", "one")), done(sent("3", "Fix it", "zero"))]).toEqual([0, 1, 1]);
  // older entries tell, but not for a command, and only so many
  const above = (text: string, entries = [one]): number => spent([sent("3", text, "zero")], viewOf(entries, { before: "9" }), true, later).size;
  expect([above("Fix it"), above("/compact"), above("Fix it", Array.from({ length: MANY }, (_, i) => entry(`e${i}`, 90, { type: "text" })))]).toEqual([0, 1, 1]);
  expect(isAbove({ ...gone, state: "missing" }, viewOf([three], { before: "9" }))).toBe(true);
  expect(shown([gone, { ...gone, request: "3", state: "missing" }], viewOf([one]), true, later).map(({ request }) => request)).toEqual(["1", "3"]);
});
