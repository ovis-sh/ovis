import { Database } from "bun:sqlite";
import { beforeEach, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const file = join(mkdtempSync(join(tmpdir(), "opencode-")), "opencode.db"), record = `${file}#ses_1`;
const store = new Database(file);
store.run("CREATE TABLE session_v2 (id TEXT, revert TEXT, directory TEXT)");
store.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
const row = (seq: number, type: string, data: Json): void => { store.run("INSERT INTO session_message VALUES (?, 'ses_1', ?, ?, ?)", [`msg_${seq}`, type, seq, JSON.stringify(data)]); };
beforeEach(() => {
  store.run("DELETE FROM session_message");
  store.run("DELETE FROM session_v2");
  store.run("INSERT INTO session_v2 VALUES ('ses_1', NULL, '/shop')");
  row(1, "user", { text: "build it" });
});
const shell = (status: string, command: string): Json => ({
  type: "tool", id: command, name: "shell", state: { status, input: { command }, content: [{ type: "text", text: "done" }] },
});

it("tells a call again under its id once it has ended, beside another that still runs", async () => {
  row(2, "assistant", { time: {}, content: [shell("running", "make"), shell("running", "test")] });
  const first = (await records.read(record))!;
  expect(first.entries).toMatchObject([{ id: "1.0", text: "build it" }, { id: "2.0", summary: "make", ok: null }, { id: "2.1", summary: "test", ok: null }]);
  store.run("UPDATE session_message SET data = ? WHERE seq = 2", [JSON.stringify({ time: { completed: 5 }, content: [shell("completed", "make"), shell("error", "test"), { type: "text", text: "It broke" }] })]);
  const next = (await records.read(record, { after: first.after }))!;
  expect(next.entries).toMatchObject([{ id: "2.0", ok: true }, { id: "2.1", ok: false }, { id: "2.2", text: "It broke" }]);
  expect((await records.read(record, { after: next.after }))!.entries).toEqual([]);
  expect(await records.detail(record, "2.0")).toBe("command: make\n\ndone");
});

it("tells the rest of an answer that a message came into while it was written", async () => {
  row(2, "assistant", { time: {}, content: [shell("running", "make")] });
  row(3, "user", { text: "and test it" });
  const { after } = (await records.read(record))!;
  store.run("UPDATE session_message SET data = ? WHERE seq = 2", [JSON.stringify({ time: { completed: 5 }, content: [shell("completed", "make"), { type: "text", text: "It is built" }] })]);
  expect((await records.read(record, { after }))!.entries).toMatchObject([{ id: "2.0", ok: true }, { id: "2.1", text: "It is built" }, { id: "3.0", text: "and test it" }]);
});

it("tells which files a turn changed once it is over, wherever reading began", async () => {
  const edit = (name: string, input: Json, status = "completed", metadata: Json = {}): Json => ({ type: "tool", id: `${name}${status}`, name, state: { status, input, metadata, content: [] } });
  row(2, "assistant", { time: { completed: 5 }, finish: "tool-calls", content: [{ ...edit("write", {}), state: { status: "completed", input: { path: "/shop/a.ts" }, content: [{ type: "text", text: "Created file successfully: a.ts" }] } }, edit("edit", { path: "/shop/not.ts" }, "error"), edit("patch", { patchText: "*** Begin Patch\n*** Update File: old.ts\n*** Move to: b.ts\n*** Update File: older.ts\n*** Move to: by.ts\n*** Delete File: by.ts\n" }, "completed", { files: [{ file: "b.ts", status: "modified" }, { file: "by.ts", status: "modified" }, { file: "by.ts", status: "deleted" }, { file: "src/c.ts", status: "added" }] })] });
  const { entries, after } = (await records.read(record, { files: true }))!;
  expect(entries.some(({ type }) => type === "files")).toBe(false);
  row(3, "assistant", { time: { completed: 6 }, finish: "stop", content: [{ type: "text", text: "Done" }] });
  expect((await records.read(record, { after, files: true }))!.entries).toMatchObject([{ text: "Done" }, { type: "files", changed: ["/shop/a.ts", "/shop/old.ts", "/shop/b.ts", "/shop/older.ts", "/shop/src/c.ts"], added: ["/shop/a.ts", "/shop/b.ts", "/shop/src/c.ts"], deleted: ["/shop/old.ts", "/shop/older.ts"] }]);
});

it("has another mark after each change, also of a row or of what was taken back, and else the same", async () => {
  const marks = [await records.mark(record)];
  row(2, "assistant", { time: {}, content: [shell("running", "make")] });
  marks.push(await records.mark(record));
  store.run("UPDATE session_message SET data = ? WHERE seq = 2", [JSON.stringify({ time: { completed: 5 }, content: [shell("completed", "make")] })]);
  marks.push(await records.mark(record));
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_1" })]);
  marks.push(await records.mark(record));
  expect(new Set(marks).size).toBe(4);
  expect(await records.mark(record)).toBe(marks[3]!);
});

it("does not go on from a message that was taken back", async () => {
  row(2, "user", { text: "wrong" });
  const { after } = (await records.read(record))!;
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_2" })]);
  expect(await records.read(record, { after })).toBeNull();
  expect((await records.read(record))!.entries.map(({ id }) => id)).toEqual(["1.0"]);
});

it("reads a long conversation page by page", async () => {
  for (let seq = 2; seq < 100; seq++) row(seq, "user", { text: `${seq}` });
  const seen: string[] = [];
  for (let before: string | undefined; ;) {
    const page = (await records.read(record, before === undefined ? {} : { before }))!;
    seen.unshift(...page.entries.map(({ id }) => id));
    if (page.before === null) break;
    before = page.before;
  }
  expect(seen).toEqual(Array.from({ length: 99 }, (_, at) => `${at + 1}.0`));
});
