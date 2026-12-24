import { afterAll, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "claude-"));
afterAll(() => rmSync(folder, { recursive: true }));
let written = 0;
const line = (value: Json): Json => ({ parentUuid: `u${written}`, uuid: `u${++written}`, timestamp: "2026-12-24T03:00:00.000Z", ...value });
const user = (content: unknown, more: Json = {}): Json => line({ type: "user", message: { role: "user", content }, ...more });
const queued = (content: string): Json => ({ type: "queue-operation", operation: "enqueue", timestamp: "2026-12-24T03:00:00.000Z", content });
const notice = (summary: string, result: string, status = "completed", run = "t1"): string =>
  `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>${run}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n<result>${result}</result>\n</task-notification>`;

/** What a phone shows that reads after every line, and whether something is still taken to run. */
async function shown(...lines: Json[]): Promise<{ notes: object[]; background: unknown }> {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), start = [
    user("go", { promptSource: "typed", permissionMode: "default" }),
    line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Agent", input: { description: "Price the path" } }] } }),
    user([{ type: "tool_result", tool_use_id: "t1", content: "started" }], { toolUseResult: { status: "async_launched", agentId: "a1" } }),
  ];
  writeFileSync(file, start.map((value) => `${JSON.stringify(value)}\n`).join(""));
  let { entries, after } = (await records.read(file))!;
  for (const value of lines) {
    appendFileSync(file, `${JSON.stringify(value)}\n`);
    const more = (await records.read(file, { after }))!, known = new Set(entries.map(({ id }) => id));
    entries = [...entries.map((entry) => more.entries.find(({ id }) => id === entry.id) ?? entry), ...more.entries.filter(({ id }) => !known.has(id))];
    after = more.after;
  }
  const whole = (await records.read(file))!;
  expect(entries).toEqual(whole.entries);
  return { notes: whole.entries.filter(({ type }) => type === "note").map((entry) => ({ ...entry, id: undefined, at: undefined })), background: (await records.work!(file)).background };
}

const pointer = notice('Agent "Price the path" finished', "This agent's report was delivered to you as a message from \"a1\" (its SubagentHandback call). Read it there; it is not repeated here.\n");
const body = "[Subagent hand-back] The text below is the final report of a subagent.\n  **No.** The path is not cheaper.";
const handback = (): Json => user(`Another Claude session sent a message:\n${body}`, { isMeta: true, origin: { kind: "peer", from: "a1", senderTaskId: "a1", name: "general-purpose", body } });
const card = { type: "note", of: "task", title: "Price the path", text: "**No.** The path is not cheaper." }, whole = notice('Agent "Price the path" finished', card.text);

it.each([
  ["handed back first", () => [handback(), queued(pointer), user(pointer)]],
  ["told of first", () => [queued(pointer), handback(), user(pointer)]],
  ["never read by Claude", () => [queued(whole)]],
  ["while Claude worked", () => [queued(whole), line({ type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification", prompt: whole, origin: { kind: "task-notification" } } })]],
])("shows the report of a subagent once, %s", async (_, lines) => {
  expect(await shown(...lines())).toEqual({ notes: [card], background: undefined });
});

it("leaves the first line of a report set in as it was", async () => {
  const code = "    const x = 1;\n\nThat is all.", origin = { kind: "peer", senderTaskId: "a1", body: `[Subagent hand-back] The text below is its report.\n${code.replace(/^/gm, "  ")}` };
  expect((await shown(user(notice('Agent "Look" finished', `\n${code}\n`)))).notes).toMatchObject([{ text: code }]);
  expect((await shown(user("Another session", { origin }))).notes).toMatchObject([{ text: code }]);
});

it("tells the reports of two subagents, and of two runs of one, apart", async () => {
  const [first, second] = [notice('Agent "Look" finished', "All is well.", "completed", "t1"), notice('Agent "Look" was stopped', "", "killed", "t2")], other = first.replaceAll("a1", "a2");
  expect((await shown(queued(first), queued(other), user(first), user("wait", { promptSource: "typed", permissionMode: "default" }), user(other), queued(second), user(second))).notes)
    .toEqual([{ text: "All is well." }, { text: "All is well." }, { text: "", ended: "cancelled" }].map((one) => ({ type: "note", of: "task", title: "Look", ...one })));
});

it("takes a task for ended by its notice, whatever its report quotes", async () => {
  const report = 'It says <status>failed</status>, <task-id>b</task-id> and <summary>Agent "x" is waiting on its own background work</summary>.';
  expect(await shown(user(notice('Agent "Look" finished', report)))).toEqual({ notes: [{ type: "note", of: "task", title: "Look", text: report }], background: undefined });
  expect((await shown(user(notice('Agent "Check <result> parsing" finished', "Fine.")))).notes).toMatchObject([{ title: "Check <result> parsing", text: "Fine." }]);
  expect(await shown(user(notice('Agent "Look" failed: API error', "", "failed")))).toEqual({ notes: [{ type: "note", of: "task", title: "Look", text: "API error", ended: "failed" }], background: undefined });
  expect((await shown(user(notice('Agent "Look" failed: Error opening "a" for reading', "", "failed")))).notes).toMatchObject([{ title: "Look", text: 'Error opening "a" for reading' }]);
  expect(await shown(user(notice('Agent "Look" is waiting on its own background work', "", "failed")))).toMatchObject({ notes: [{ title: "Look", ended: "failed" }], background: undefined });
  expect(await shown(user(notice('Agent "Look" is waiting on its own background work', "")))).toEqual({ notes: [], background: true });
  // it goes on by a message after its end
  expect(await shown(user(notice('Agent "Look" finished', "Seen")), user([{ type: "tool_result", tool_use_id: "t2", content: "Resuming agent look" }], { toolUseResult: { success: true, resumedAgentId: "a1" } }))).toMatchObject({ background: true });
});

it("says how full its memory is only by the size Claude Code told for this conversation and this model", async () => {
  const home = process.env["HOME"], project = join(folder, "projects", "p"), kept = join(folder, ".herdr", "statusline-context"), session = crypto.randomUUID(), file = join(project, `${session}.jsonl`);
  for (const place of [project, kept]) mkdirSync(place, { recursive: true });
  process.env["HOME"] = folder;
  try {
    const answer = (model: string, input: number): Json => line({ type: "assistant", message: { model, content: [{ type: "text", text: "ok" }], usage: { input_tokens: 2, cache_creation_input_tokens: 1_000, cache_read_input_tokens: input, output_tokens: 900 } } });
    let after = "0", known = {};
    /** All of it, which is the same for whoever has followed it from its beginning. */
    const read = async (...lines: Json[]) => {
      appendFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join(""));
      const part = (await records.read(file, { after }))!, { runs } = (await records.read(file))!;
      after = part.after;
      expect(known = { ...known, ...part.runs }).toEqual(runs!);
      return runs;
    };
    expect(await read(user("go", { permissionMode: "plan" }), answer("claude-opus-5-6", 40_000))).toMatchObject({ context: null, plans: true });
    const before = await records.mark(file);
    writeFileSync(join(kept, `${createHash("sha256").update(realpathSync(folder)).digest("hex").slice(0, 16)}-${session}.json`), JSON.stringify({ session_id: session, model: "claude-opus-5-6", window: 1_000_000 }));
    // it may come later than the answer, which somebody has seen by then
    expect(await records.mark(file)).not.toBe(before);
    expect(await read()).toMatchObject({ context: { used: 41_002, window: 1_000_000 } });
    expect(await read({ type: "permission-mode", permissionMode: "default" })).toMatchObject({ context: { used: 41_002, window: 1_000_000 }, plans: false });
    // a subagent has a memory of its own, and another model may have another size
    expect(await read({ ...answer("claude-opus-5-6", 900_000), isSidechain: true })).toMatchObject({ context: { used: 41_002 } });
    expect(await read(answer("claude-haiku-4-5", 50_000))).toMatchObject({ context: null });
    expect(await read(answer("claude-opus-5-6", 50_000))).toMatchObject({ context: { used: 51_002 } });
    expect(await read(line({ type: "user", message: { role: "user", content: "<local-command-stdout>Set model to `claude-opus-5-6` and saved as your default for new sessions</local-command-stdout>" } }))).toMatchObject({ model: { id: "claude-opus-5-6" }, context: null });
    // after it was shortened nobody knows until the next answer
    expect(await read(answer("claude-opus-5-6", 50_000), line({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" }))).toMatchObject({ context: null });
  } finally { process.env["HOME"] = home; }
});
