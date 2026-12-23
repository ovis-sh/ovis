import { Database } from "bun:sqlite";
import { expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const file = join(mkdtempSync(join(tmpdir(), "opencode-")), "opencode.db"), record = `${file}#ses_1`;
const store = new Database(file);
store.run("CREATE TABLE session_v2 (id TEXT, revert TEXT)");
store.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
store.run("INSERT INTO session_v2 VALUES ('ses_1', NULL)");
const row = (seq: number, type: string, data: Json): void => { store.run("INSERT INTO session_message VALUES (?, 'ses_1', ?, ?, ?)", [`msg_${seq}`, type, seq, JSON.stringify(data)]); };
const shell = (status: string, command: string): Json => ({
  type: "tool", id: command, name: "shell", state: { status, input: { command }, content: [{ type: "text", text: "done" }] },
});

it("tells a call again under its id once it has ended, beside another that still runs", async () => {
  row(1, "user", { text: "build it" });
  row(2, "assistant", { time: {}, content: [shell("running", "make"), shell("running", "test")] });
  const first = (await records.read(record))!;
  expect(first.entries).toMatchObject([{ id: "1.0", text: "build it" }, { id: "2.0", summary: "make", ok: null }, { id: "2.1", summary: "test", ok: null }]);
  store.run("UPDATE session_message SET data = ? WHERE seq = 2", [JSON.stringify({ time: { completed: 5 }, content: [shell("completed", "make"), shell("error", "test"), { type: "text", text: "It broke" }] })]);
  const next = (await records.read(record, { after: first.after }))!;
  expect(next.entries).toMatchObject([{ id: "2.0", ok: true }, { id: "2.1", ok: false }, { id: "2.2", text: "It broke" }]);
  expect((await records.read(record, { after: next.after }))!.entries).toEqual([]);
  expect(await records.detail(record, "2.0")).toBe("command: make\n\ndone");
});

it("does not go on from a message that was taken back", async () => {
  row(3, "user", { text: "wrong" });
  const { after } = (await records.read(record))!;
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_3" })]);
  expect(await records.read(record, { after })).toBeNull();
  expect((await records.read(record))!.entries.map(({ id }) => id)).toEqual(["1.0", "2.0", "2.1", "2.2"]);
});

it("reads a long conversation page by page", async () => {
  store.run("UPDATE session_v2 SET revert = NULL");
  for (let seq = 4; seq < 100; seq++) row(seq, "user", { text: `${seq}` });
  const seen: string[] = [];
  for (let before: string | undefined; ;) {
    const page = (await records.read(record, before === undefined ? {} : { before }))!;
    seen.unshift(...page.entries.map(({ id }) => id));
    if (page.before === null) break;
    before = page.before;
  }
  expect(seen).toEqual(["1.0", "2.0", "2.1", "2.2", ...Array.from({ length: 97 }, (_, at) => `${at + 3}.0`)]);
});
