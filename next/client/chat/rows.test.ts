import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import type { Sent } from "../outbox.ts";
import { rowsOf, shown } from "./rows.ts";

const entry = (id: string, at: number, more: object): Entry => ({ id, at, files: [], name: "Bash", summary: "", ok: true, detail: true, text: id, ...more }) as unknown as Entry;

it("counts a turn that another session began from there, and not one that a task spoke into", () => {
  const rows = rowsOf([
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("task", 5_000, { type: "note", of: "task" }), entry("t2", 9_000, { type: "tool" }), entry("done", 11_000, { type: "text" }),
    entry("session", 3_600_000, { type: "note", of: "session" }), entry("t3", 3_601_000, { type: "tool" }), entry("read", 3_605_000, { type: "text" }),
  ], [], { resting: true, thinking: false });
  expect(rows.flatMap((row) => row.kind === "work" ? [row.took] : [])).toEqual([null, 10_999, 5_000]);
  expect(rows.flatMap((row) => row.kind === "entry" && row.begins ? [row.id] : [])).toEqual(["session"]);
});

it("shows no word of a conversation that /clear has emptied, and one that nobody has answered yet stays", () => {
  const said = (request: string, text: string, after: string | null): Sent => ({ request, address: "", pane: "p", made: 1, settled: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: after, after } }) as Sent;
  const first = said("1", "count the bolts", null), clear = said("2", "/clear", "answer"), next = said("3", "count the nuts", null);
  const left = (...sent: Sent[]): string[] => shown(sent, [], true, 2).map(({ request }) => request);
  expect(left(first)).toEqual(["1"]);
  expect(left(first, clear)).toEqual([]);
  expect(left(first, clear, next)).toEqual(["3"]);
  // said while the agent was still starting, and its screen stood there
  expect(left(said("4", "count the bolts", "terminal"))).toEqual(["4"]);
});
