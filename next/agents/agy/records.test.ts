import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "agy-"));
afterAll(() => rmSync(folder, { recursive: true }));

const TASK = "11111111-2222-3333-4444-555555555555/task-2", HELPER = "66666666-7777-8888-9999-000000000000", TIMES = "Created At: 2026-12-24T03:19:25+09:00\nCompleted At: 2026-12-24T03:19:26+09:00\n";
const calls = (step: number, name: string, args: Json = {}): Json => ({ step_index: step, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name, args }] });
const answers = (step: number, content: string, status = "DONE"): Json => ({ step_index: step, type: "GENERIC", status, content });
/** What Antigravity tells its model, as 1.6.3 writes it. */
const told = (step: number, sender: string, text: string): Json => ({ step_index: step, type: "SYSTEM_MESSAGE", source: "SYSTEM", status: "DONE", content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-24T03:19:26+09:00 sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>` });
const starts = [calls(1, "run_command", { CommandLine: "make test" }), answers(2, `Created At: 2026-12-24T03:18:29+09:00\nTool is running as a background task with task id: ${TASK}\nTask Description: make test`, "RUNNING"), { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", content: "The tests run." }];
const invokes = [calls(1, "invoke_subagent", { Role: "Reader" }), answers(2, `${TIMES}Created the following subagent: {\n  "conversationId": "${HELPER}"\n}`)];

/** Whether something goes on after each of the lines that follow the start. */
async function after(start: Json[], ...lines: Json[]): Promise<(boolean | string)[]> {
  const file = join(folder, crypto.randomUUID()), write = (line: Json): string => `${JSON.stringify(line)}\n`, seen: (boolean | string)[] = [];
  writeFileSync(file, [{ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>\ngo\n</USER_REQUEST>" }, ...start].map(write).join(""));
  for (const line of [undefined, ...lines]) {
    if (line) appendFileSync(file, write(line));
    seen.push((await records.work!(file)).goesOn.background === true);
  }
  const [task] = (await records.work!(file)).tasks;
  return [...seen, ...task ? [task.state] : []];
}

it("knows a command that goes on after its turn until its end, however that is told", async () => {
  expect(await after(starts, told(4, TASK, "Background command is still running after 999s"), told(5, TASK, `Task id "${TASK}" finished with result:\nCommand exited with code 1`))).toEqual([true, true, false, "failed"]);
  for (const [end, how] of [[`Task "${TASK}" cancelled.`, "cancelled"], [`Task: ${TASK}\nStatus: DONE`, "done"]] as const) expect(await after(starts, answers(4, `${TIMES}Task: ${TASK}\nStatus: RUNNING`), answers(5, `${TIMES}${end}`))).toEqual([true, true, false, how]);
  expect(await after(starts, told(4, "system", "[Notice] All your subagents and background tasks have been stopped due to server restart."))).toEqual([true, false, "lost"]);
  // a file it reads may say the same
  expect(await after([calls(1, "read_file"), answers(2, `${TIMES}1: Created the following subagent: {"conversationId": "${HELPER}"}`)])).toEqual([false]);
});

it("knows a helper that goes on, also again by a message", async () => {
  expect(await after(invokes, told(3, "system", `Subagent ${HELPER} has gone idle. This was the subagent's most recent response:\nRead.`), calls(4, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(5, `${TIMES}Message sent to ${HELPER}.`), told(6, "system", `Subagent ${HELPER} failed: no more tokens`))).toEqual([true, false, false, true, false, "failed"]);
});

it("tells its plan", async () => {
  writeFileSync(join(folder, "plan"), `${JSON.stringify(calls(1, "update_steps", { steps: [{ title: "Read", status: "done" }, { title: "Mend", status: "in_progress" }, { title: "Sweep", status: "pending" }] }))}\n`);
  expect((await records.work!(join(folder, "plan"))).plan).toMatchObject([{ title: "Read", state: "done" }, { title: "Mend", state: "now" }, { title: "Sweep", state: "open" }]);
});
