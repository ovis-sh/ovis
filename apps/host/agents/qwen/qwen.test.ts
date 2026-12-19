import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HistoryChanged } from "../common/conversation-shared.ts";
import { transcriptPage } from "../../panes/transcript-pages.ts";
import { parseQwenTranscript, qwenTranscript, type QwenProcess } from "./qwen.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ovis-qwen-"));
  roots.push(root);
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const runtime = join(root, "runtime");
  const chats = join(runtime, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), "chats");
  mkdirSync(chats, { recursive: true });
  const process: QwenProcess = { pid: 42, namespace: 9, start: "boot:10", cwd, runtime };
  const writeSidecar = (id: string, extra: Record<string, unknown> = {}) => {
    writeFileSync(join(chats, `${id}.runtime.json`), JSON.stringify({
      schema_version: 1, pid: process.pid, pid_ns: process.namespace, proc_start: process.start, work_dir: cwd, session_id: id, ...extra,
    }));
  };
  return { root, chats, process, writeSidecar };
}

const jsonl = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
const user = (uuid: string, text: string) => ({ uuid, type: "user", message: { role: "user", parts: [{ text }] } });
const reply = (uuid: string, text: string) => ({ uuid, type: "assistant", message: { role: "model", parts: [{ text }] } });

test("binds the live Qwen process even with a newer transcript in the same directory", () => {
  const { chats, process, writeSidecar } = fixture();
  const active = join(chats, "active.jsonl");
  writeSidecar("active");
  writeFileSync(active, jsonl(user("x", "active")));
  writeSidecar("stale", { proc_start: "boot:9" });
  writeFileSync(join(chats, "stale.jsonl"), jsonl(user("y", "unrelated")));
  writeSidecar("foreign", { pid_ns: 12 });
  writeFileSync(join(chats, "foreign.jsonl"), jsonl(user("z", "foreign")));
  expect(qwenTranscript(process)?.path).toBe(active);
  writeSidecar("ambiguous");
  expect(qwenTranscript(process)).toBeNull();
});

test("does not read a transcript linked outside the session folder", () => {
  const { root, chats, process, writeSidecar } = fixture();
  writeFileSync(join(root, "outside.jsonl"), jsonl(user("x", "wrong file")));
  writeSidecar("linked");
  symlinkSync(join(root, "outside.jsonl"), join(chats, "linked.jsonl"));
  expect(qwenTranscript(process)).toBeNull();
});

test("reads user and model text while ignoring tool responses, private thoughts and system records", () => {
  const turns = parseQwenTranscript(jsonl(
    user("u", "Question"),
    { type: "system", subtype: "permission_context_snapshot", message: { role: "user", parts: [{ text: "Internal" }] } },
    { type: "user", message: { role: "user", parts: [{ text: "Tool output" }, { functionResponse: {} }] } },
    { type: "assistant", message: { role: "model", parts: [{ text: "Thought", thought: true }, { text: "Answer" }] } },
  ));
  expect(turns.map(t => [t.role, t.parts])).toEqual([
    ["user", [{ kind: "text", text: "Question" }]], ["assistant", [{ kind: "text", text: "Answer" }]],
  ]);
});

test("pages older Qwen turns and invalidates the cursor after a rewind", () => {
  const { chats } = fixture();
  const path = join(chats, "active.jsonl");
  writeFileSync(path, jsonl(user("u1", "First"), reply("a1", "First reply"), user("u2", "Second"), reply("a2", "Discarded reply")));
  const newest = transcriptPage("qwen-transcript", path, { prompts: 1 });
  expect(newest.turns[0]?.parts).toEqual([{ kind: "text", text: "Second" }]);
  expect(transcriptPage("qwen-transcript", path, { before: newest.cursor! }).turns[0]?.parts).toEqual([{ kind: "text", text: "First" }]);
  appendFileSync(path, jsonl({ uuid: "r", type: "system", subtype: "rewind", parentUuid: "a1" }, user("u3", "Replacement"), reply("a3", "New reply")));
  expect(() => transcriptPage("qwen-transcript", path, { before: newest.cursor! })).toThrow(HistoryChanged);
  const turns = transcriptPage("qwen-transcript", path).turns;
  expect(turns.flatMap(t => t.parts)).toEqual(["First", "First reply", "Replacement", "New reply"].map(text => ({ kind: "text", text })));
});
