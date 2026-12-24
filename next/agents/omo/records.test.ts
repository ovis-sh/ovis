import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "../agent.ts";
import { agentOf } from "../index.ts";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "omo-"));
afterAll(() => rmSync(folder, { recursive: true }));

const answered = (toolName: string, details: Json): Json => ({ type: "message", timestamp: "2026-12-24T03:00:00Z", message: { role: "toolResult", toolCallId: "t1", toolName, content: [], details } });
const said = (customType: string, details: Json): Json => ({ type: "custom_message", timestamp: "2026-12-24T03:00:09Z", customType, display: true, content: "", details });
/** What an agent has beside its answer after these lines, in short. */
async function told(agent: string, ...lines: Json[]): Promise<string[]> {
  const file = join(folder, crypto.randomUUID());
  writeFileSync(file, lines.map((line, i) => `${JSON.stringify({ ...line, timestamp: `2026-12-24T03:00:0${i}Z` })}\n`).join(""));
  const work = await (agentOf(agent) as Agent).records!.work!(file, true);
  return [...work.tasks(), ...work.plan].map(({ title, state }) => `${title} ${state}`);
}

it("tells what OmO started, how it ended, and that it goes on by a message", async () => {
  const start = answered("task", { task_id: "st_1", status: "running", items: [{ task_id: "st_1", name: "a", task_summary: "Read the shop", status: "running" }, { task_id: "st_2", name: "b", task_summary: "Mend the till", status: "running" }] });
  const wakes = said("omo-senpi:wake", { producerDetails: [{ customType: "senpi-task.completion", details: [{ task_id: "st_1", name: "a", status: "error", error: "No" }] }] });
  expect(await told("omo", start, wakes, answered("task_cancel", { kind: "cancelled", task_id: "st_2", status: "cancelled" }))).toEqual(["Mend the till cancelled", "Read the shop failed"]);
  expect(await told("omo", start, wakes, said("senpi-task.send-outcome", { kind: "revived", task_id: "st_1" }))).toEqual(["Read the shop runs", "Mend the till runs"]);
  const [one, two] = ["Read", "Mend"].map((task_summary, i) => answered("task", { task_id: `st_${i + 1}`, status: "running", task_summary }));
  expect(await told("omo", one!, wakes, two!, said("senpi-task.send-outcome", { kind: "revived", task_id: "st_1" }))).toEqual(["Read runs", "Mend runs"]);
  // mostly the answer to its message alone says so
  expect(await told("omo", start, wakes, answered("task_send", { kind: "revived", task_id: "st_1" }))).toEqual(["Read the shop runs", "Mend the till runs"]);
  expect(await told("omo", start, answered("task_send", { kind: "queued", task_id: "st_3" }))).toEqual(["Mend the till runs", "Read the shop runs"]);
});

it("counts from its start for one that gets a message on its way, and anew for one that had ended", async () => {
  const start = answered("task", { task_id: "st_1", status: "running", task_summary: "Read" }), later = (kind: string, more: Json = {}): Json => ({ ...answered("task_send", { kind, task_id: "st_1", ...more }), timestamp: "2026-12-24T04:00:00Z" });
  const began = async (...lines: Json[]): Promise<(number | null)[]> => { const file = join(folder, crypto.randomUUID()); writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); return (await records.work!(file, true)).tasks().map(({ began }) => began); };
  expect(await began(start, later("steered", { status: "running" }))).toEqual([Date.parse(start["timestamp"])]);
  expect(await began(start, answered("task_output", { task_id: "st_1", status: "completed" }), later("revived"))).toEqual([Date.parse("2026-12-24T04:00:00Z")]);
});

it("tells what Oh My Pi started and how it ended", async () => {
  const start = [answered("task", { progress: [{ id: "Reader", task: "Read the shop\nAll of it" }], async: { state: "running", jobId: "Reader" } }), { type: "message", timestamp: "2026-12-24T03:00:00Z", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "make", i: "Building" } }] } }, answered("bash", { async: { state: "running", jobId: "bg_1" } })];
  expect(await told("omp", ...start, said("async-result", { jobs: [{ jobId: "Reader", type: "task" }] }), answered("wait", { op: "wait", jobs: [{ id: "bg_1", status: "failed" }] }))).toEqual(["Building failed", "Read the shop done"]);
  // what the chat shows of it has no tags for the model
  const file = join(folder, crypto.randomUUID());
  writeFileSync(file, `${JSON.stringify({ ...said("async-result", { jobs: [{ jobId: "Reader" }] }), content: "<system-notice>\nReader is done\n</system-notice>" })}\n`);
  expect((await (agentOf("omp") as Agent).records!.read(file))!.entries).toMatchObject([{ type: "note", text: "Reader is done" }]);
});

it("tells the plan as it was written last, without what was dropped", async () => {
  const todo = (...tasks: [string, string][]): Json => answered("todo", { phases: [{ name: "One", tasks: tasks.map(([content, status]) => ({ content, status })) }] });
  expect(await told("omo", todo(["Read", "pending"]), todo(["Read", "completed"], ["Mend", "in_progress"], ["Paint", "dropped"], ["Sweep", "blocked"]))).toEqual(["Read done", "Mend now", "Sweep open"]);
});
