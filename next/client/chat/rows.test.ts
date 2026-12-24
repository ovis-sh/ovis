import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import { rowsOf } from "./rows.ts";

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
