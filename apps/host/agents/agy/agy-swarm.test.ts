import { afterEach, expect, it } from "bun:test";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import { agyTasks, readTaskLine, taskCount, type SessionTasks } from "../../panes/agent-tasks.ts";
import { followAgyWorkers } from "./agy-swarm.ts";

const newDir = tempFolders("agy-swarm-");
afterEach(newDir.removeAll);
const READER = "11111111-1111-4111-8111-111111111111", WRITER = "22222222-2222-4222-8222-222222222222";
const TIMES = "Created At: 2026-12-30T01:41:45+09:00\nCompleted At: 2026-12-30T01:41:50+09:00\n";
type Step = Record<string, unknown> & { step_index: number };
const step = (step_index: number, type: string, content: string, extra: Record<string, unknown> = {}): Step => ({ step_index, type, status: "DONE", content, ...extra });
const calls = (i: number, name: string, args: Record<string, unknown> = {}) => step(i, "PLANNER_RESPONSE", "", { tool_calls: [{ name, args }] });
const add = (i: number, name: string, conversation_id: string) =>
  [calls(i, "swarm", { action: "add", name }), step(i + 1, "GENERIC", TIMES + JSON.stringify({ status: "added", name, model: "gemini-4-neon-high", conversation_id }))];
const kill = (i: number, name: string) => [calls(i, "swarm", { action: "kill", name }), step(i + 1, "GENERIC", `${TIMES}{"status":"killed","name":"${name}"}`)];
const rests = (i: number) => [calls(i, "swarm_wait"), step(i + 1, "GENERIC", `${TIMES}Waiting for any message posted after #3.`)];
const says = (i: number) => step(i, "PLANNER_RESPONSE", "Done.");
const system = (i: number, text: string, sender = "system") => step(i, "SYSTEM_MESSAGE", `<SYSTEM_MESSAGE>\n[Message] sender=${sender} content=${text}\n</SYSTEM_MESSAGE>`, { source: "SYSTEM" });

function swarm() {
  const root = newDir(), state: SessionTasks = { tasks: new Map(), promptAt: null };
  const at = (id: string) => join(root, id, ".system_generated", "logs", "transcript_full.jsonl");
  const line = (entry: Step) => JSON.stringify({ created_at: new Date(entry.step_index * 1000).toISOString(), ...entry });
  return {
    own: (...entries: Step[]) => { for (const entry of entries) readTaskLine("agy", state, line(entry)); },
    worker: (id: string, ...entries: Step[]) => { mkdirSync(dirname(at(id)), { recursive: true }); appendFileSync(at(id), entries.map((entry) => `${line(entry)}\n`).join("")); },
    raw: (id: string, text: string) => { mkdirSync(dirname(at(id)), { recursive: true }); appendFileSync(at(id), text); },
    stands: (started: number | null = null, slack?: number) => {
      followAgyWorkers(state, at("own"));
      return { tasks: Object.fromEntries(agyTasks(state, started, 100_000, slack).map((task) => [task.title, task.status])), running: taskCount(state, started, 100_000, slack).running };
    },
  };
}

it("tells a swarm's workers as they work, rest and are killed", () => {
  const { own, worker, stands } = swarm();
  own(...add(1, "reader", READER), ...add(3, "writer", WRITER));
  expect(stands()).toEqual({ tasks: { reader: "running", writer: "running" }, running: 2 });
  worker(READER, system(5, "You have just started."), ...rests(6));
  worker(WRITER, calls(6, "read_file"));
  expect(stands()).toEqual({ tasks: { reader: "completed", writer: "running" }, running: 1 });
  worker(READER, system(9, "[swarm] new board message #4"));
  worker(WRITER, says(9));
  expect(stands()).toEqual({ tasks: { reader: "running", writer: "completed" }, running: 1 });
  own(...kill(10, "reader"), ...kill(12, "writer"));
  worker(WRITER, calls(20, "read_file"));
  // one that rested had done its work, and what a killed one still writes brings it back no more
  expect(stands()).toEqual({ tasks: { reader: "cancelled", writer: "completed" }, running: 0 });
});

it("counts a worker's own command and its own workers as its work, but no server it left running", () => {
  const { own, worker, stands } = swarm(), command = (i: number) => step(i, "GENERIC", `Tool is running as a background task with task id: ${READER}/task-${i}`, { status: "RUNNING" });
  own(...add(1, "reader", READER));
  worker(READER, calls(3, "run_command", { IsDaemon: true }), command(4), says(5));
  expect(stands().tasks).toEqual({ reader: "completed" });
  worker(READER, calls(6, "run_command"), command(7), says(8));
  expect(stands().tasks).toEqual({ reader: "running" });
  worker(READER, system(9, `Task id "${READER}/task-7" finished with result:\nok`, `${READER}/task-7`), ...add(10, "inner", WRITER), ...rests(12));
  expect(stands().tasks).toEqual({ reader: "running" });
  worker(WRITER, says(14));
  expect(stands().tasks).toEqual({ reader: "completed" });
});

it("loses a worker with the Agy that ran it, until it goes on in the next one", () => {
  const { own, worker, stands } = swarm();
  own(...add(1, "reader", READER));
  worker(READER, calls(3, "read_file"));
  expect(stands(10_000, 0)).toEqual({ tasks: { reader: "lost" }, running: 0 });
  own(system(5, "[Notice] All your subagents and background tasks have been stopped due to server restart."));
  expect(stands()).toEqual({ tasks: { reader: "lost" }, running: 0 });
  worker(READER, calls(12, "read_file"));
  expect(stands(10_000, 0)).toEqual({ tasks: { reader: "running" }, running: 1 });
});

it("reads on from a line that was still being written, and only the end of a long transcript", () => {
  const { own, worker, raw, stands } = swarm();
  own(...add(1, "reader", READER));
  worker(READER, step(3, "GENERIC", "x".repeat(1_500_000)), calls(4, "read_file"));
  expect(stands().tasks).toEqual({ reader: "running" });
  const last = JSON.stringify({ ...says(5), created_at: new Date(5000).toISOString() });
  raw(READER, last.slice(0, 40));
  expect(stands().tasks).toEqual({ reader: "running" });
  raw(READER, `${last.slice(40)}\n`);
  expect(stands().tasks).toEqual({ reader: "completed" });
});
