import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import type { Sent } from "../outbox.ts";
import { rowsOf, shown } from "./rows.ts";

const entry = (id: string, at: number, more: object): Entry => ({ id, at, files: [], name: "Bash", summary: "", ok: true, detail: true, text: id, ...more }) as unknown as Entry;

it("counts a turn that another session began from there, and not one that a task spoke into", () => {
  const rows = rowsOf([
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("task", 5_000, { type: "note", of: "task" }), entry("t2", 9_000, { type: "tool" }), entry("done", 11_000, { type: "text" }), entry("changed", 11_000, { type: "files" }),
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

it("shows what was sent until the record has it, and not where another conversation has it", () => {
  const sent = (request: string, conversation: string, after: string, state = "delivered"): Sent => ({ request, state, settled: Date.now(), what: { kind: "message", text: "Go on", files: [], conversation, after } }) as unknown as Sent;
  const all = [sent("old", "a", "a9"), sent("new", "b", "b1")], here = [entry("b1", 1, { type: "text" })];
  const left = (sent: Sent[], entries: Entry[]): string[] => shown(sent, entries, false, "b").map(({ request }) => request);
  expect(left(all, here)).toEqual(["new"]);
  expect(left(all, [...here, entry("b2", 2, { type: "user", text: "Go on" })])).toEqual([]);
  // twice the same words are two messages, and one that was refused is told wherever it is
  expect(left([...all, sent("again", "b", "b1")], [...here, entry("b2", 2, { type: "user", text: "Go on" })])).toEqual(["again"]);
  expect(left([sent("no", "a", "a9", "refused")], here)).toEqual(["no"]);
});

it("shows no word of a conversation that /clear has emptied, and one that nobody has answered yet stays", () => {
  const said = (request: string, text: string, after: string | null): Sent => ({ request, address: "", pane: "p", made: 1, settled: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: after, after } }) as Sent;
  const first = said("1", "count the bolts", null), clear = said("2", "/clear", "answer"), next = said("3", "count the nuts", null);
  const left = (...sent: Sent[]): string[] => shown(sent, [], true, null, 2).map(({ request }) => request);
  expect(left(first)).toEqual(["1"]);
  expect(left(first, clear)).toEqual([]);
  expect(left(first, clear, next)).toEqual(["3"]);
  // the empty one has another name by now, and the agent is at work
  expect(shown([first, clear, { ...next, what: { ...next.what, conversation: "b" } } as Sent], [], false, "c", 2).map(({ request }) => request)).toEqual(["1", "3"]);
  // said while the agent was still starting, and its screen stood there
  expect(left(said("4", "count the bolts", "terminal"))).toEqual(["4"]);
});
