import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    seen.push((await records.work!(file)).goesOn().background === true);
  }
  const [task] = (await records.work!(file)).tasks();
  return [...seen, ...task ? [task.state] : []];
}

it("finds the conversation of a helper beside its own, and that of nobody else", async () => {
  const at = (id: string): string => join(folder, id, ".system_generated/logs/transcript_full.jsonl"), own = at("own"), other = "77777777-7777-8888-9999-000000000000";
  for (const [path, lines] of [[own, invokes], [at(HELPER), [{ step_index: 0, type: "USER_INPUT", content: "Read the till" }]], [at(other), []]] as const) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  }
  const its = await records.helper!(own, HELPER);
  expect((await records.read(its!))!.entries).toMatchObject([{ type: "user", text: "Read the till" }]);
  // whom it wrote to is no helper of it by that, as who made it is not one of a helper that reports
  appendFileSync(own, `${JSON.stringify(answers(3, `${TIMES}Message sent to "${other}".`))}\n`);
  expect([await records.helper!(own, other), await records.helper!(own, "own"), await records.helper!(at(HELPER), HELPER)]).toEqual([null, null, null]);
  // and one that ended long ago still is one
  appendFileSync(own, [told(4, HELPER, "Read."), ...Array.from({ length: 12 }, (_, i) => [answers(5 + 2 * i, `${TIMES}Tool is running as a background task with task id: own/task-${i}`, "RUNNING"), told(6 + 2 * i, `own/task-${i}`, `Task id "own/task-${i}" finished`)]).flat()].map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await records.work!(own, true)).tasks().some(({ id }) => id === HELPER)).toBe(false);
  expect(await records.helper!(own, HELPER)).toBe(its);
});

it("knows a command that goes on after its turn until its end, however that is told", async () => {
  expect(await after(starts, told(4, TASK, "Background command is still running after 999s"), told(5, TASK, `Task id "${TASK}" finished with result:\nCommand exited with code 1`))).toEqual([true, true, false, "failed"]);
  const ends = async (text: string): Promise<unknown> => (await after(starts, told(4, TASK, `Task id "${TASK}" ${text}`))).at(-1);
  expect(await ends("finished with result:\nThe tool's output was truncated\n\n/tmp/log\nDuration: 9s\nCommand exited with code 2\nOutput:\n")).toBe("failed");
  expect(await ends("finished with result:\nDuration: 9s\nCommand exited with code 0\nOutput:\nCommand exited with code 1")).toBe("done");
  expect([await ends("failed with result:\nNo"), await ends("was canceled with result:\n")]).toEqual(["failed", "cancelled"]);
  for (const [end, how] of [[`Task "${TASK}" cancelled.`, "cancelled"], [`Task: ${TASK}\nStatus: DONE`, "done"]] as const) expect(await after(starts, answers(4, `${TIMES}Task: ${TASK}\nStatus: RUNNING`), answers(5, `${TIMES}${end}`))).toEqual([true, true, false, how]);
  expect(await after(starts, told(4, "system", "[Notice] All your subagents and background tasks have been stopped due to server restart."))).toEqual([true, false, "lost"]);
  // a file it reads may say the same
  expect(await after([calls(1, "read_file"), answers(2, `${TIMES}1: Created the following subagent: {"conversationId": "${HELPER}"}`)])).toEqual([false]);
});

it("knows a helper that goes on, also again by a message", async () => {
  expect(await after(invokes, told(3, "system", `Subagent ${HELPER} has gone idle. This was the subagent's most recent response:\nRead.`), calls(4, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(5, `${TIMES}Message sent to "${HELPER}".`), told(6, "system", `Subagent ${HELPER} failed: no more tokens`))).toEqual([true, false, false, true, false, "failed"]);
  expect(await after(invokes, told(3, HELPER, "Read."), calls(4, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(5, `${TIMES}Cannot send to a killed subagent`))).toEqual([true, false, false, false, "done"]);
  // one of an earlier turn, which is not read any more
  expect(await after([calls(1, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(2, `${TIMES}Message sent to "${HELPER}".`)], told(3, HELPER, "Read."))).toEqual([true, false, "done"]);
  // what most of them end with, and what ends the others
  expect(await after(invokes, told(3, HELPER, "I read it all."))).toEqual([true, false, "done"]);
  expect(await after(invokes, told(3, "system", `Subagent "${HELPER}" has been explicitly canceled by the user.`))).toEqual([true, false, "cancelled"]);
  expect(await after(invokes, told(3, "system", `The subagent Reader with id "${HELPER}" encountered an error: none left`))).toEqual([true, false, "failed"]);
  expect(await after(invokes, calls(3, "manage_subagents", { Action: "list" }), calls(5, "manage_subagents", { Action: "kill", ConversationIds: [HELPER] }))).toEqual([true, true, false, "cancelled"]);
  expect(await after(invokes, calls(3, "manage_subagents", { Action: "kill_all" }))).toEqual([true, false, "cancelled"]);
});

it("does not wait for a server, for what comes back every few minutes, nor for a timer whose time has passed", async () => {
  const runs = answers(2, `${TIMES}Tool is running as a background task with task id: ${TASK}`, "RUNNING"), timer = (from: number): Json => ({ ...calls(1, "schedule", { DurationSeconds: 60, TimerCondition: "the build" }), created_at: new Date(from).toISOString() });
  expect(await after([calls(1, "run_command", { CommandLine: "bun dev", IsDaemon: true }), runs])).toEqual([false, "runs"]);
  // that it came back once is not its end
  expect(await after([calls(1, "schedule", { CronExpression: "*/5 * * * *" }), runs], told(3, TASK, "Look again"), answers(4, `${TIMES}Task "${TASK}" cancelled.`))).toEqual([false, false, false, "cancelled"]);
  expect(await after([calls(1, "schedule", { CronExpression: "*/5 * * * *" }), runs], told(3, TASK, "Look again"))).toEqual([false, false, "runs"]);
  expect(await after([timer(Date.now()), runs], told(3, TASK, "The time is up"))).toEqual([true, false, "done"]);
  expect(await after([timer(Date.now() - 120_000), runs])).toEqual([false]);
});

it("goes on while it waits for a word of its swarm, which is no task", async () => {
  const waits = [calls(1, "swarm_wait"), answers(2, `${TIMES}Waiting for a message that calls on you by name, or on @all posted after #3.`)];
  expect(await after(waits, told(3, "[swarm]", "#4 Reader: done"), { step_index: 4, type: "PLANNER_RESPONSE", status: "DONE", content: "All is read." })).toEqual([true, true, false]);
  // what it waited for has ended with the program
  expect(await after(waits, told(3, "system", "[Notice] All your subagents and background tasks have been stopped due to server restart."))).toEqual([true, false]);
  const file = join(folder, crypto.randomUUID()), at = Date.parse("2026-12-24T03:00:00Z");
  writeFileSync(file, waits.map((line) => `${JSON.stringify({ ...line, created_at: new Date(at).toISOString() })}\n`).join(""));
  const work = await records.work!(file);
  expect([work.goesOn(at - 1).background, work.goesOn(at + 1).background]).toEqual([true, undefined]);
});

it("keeps what a turn has started when a message gets in on its way, and not when the next turn begins", async () => {
  const says = (step: number, text: string): Json => ({ step_index: step, type: "USER_INPUT", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  expect(await after(starts.slice(0, 2), says(3, "and the lint"), { ...starts[2]!, step_index: 4 }, says(5, "next"))).toEqual([true, true, true, false, "runs"]);
});

it("tells its plan", async () => {
  writeFileSync(join(folder, "plan"), `${JSON.stringify(calls(1, "update_steps", { steps: [{ title: "Read", status: "done" }, { title: "Ask", status: "skipped" }, { title: "Mend", status: "in_progress" }, { title: "Sweep", status: "pending" }] }))}\n`);
  expect((await records.work!(join(folder, "plan"))).plan).toMatchObject([{ title: "Read", state: "done" }, { title: "Mend", state: "now" }, { title: "Sweep", state: "open" }]);
});
