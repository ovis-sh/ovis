import { Database } from "bun:sqlite";
import { afterAll, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { appendFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Json } from "../jsonl.ts";
import { darwinLock, darwinLocks, forgetPresenceCache, namedSession, windowsLock } from "./presence.ts";
import { BESIDE, records } from "./records.ts";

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

const LOCK_HOLDER = `
import { dlopen, FFIType } from "bun:ffi";
import { closeSync, constants, openSync } from "node:fs";
const { symbols } = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});
const held = new Map();
function releaseAll() {
  for (const fd of held.values()) { try { symbols.flock(fd, 8); } catch {} try { closeSync(fd); } catch {} }
  held.clear();
}
function take(path, mode) {
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  if (mode !== "open") {
    if (symbols.flock(fd, (mode === "shared" ? 1 : 2) | 4) !== 0) throw new Error("flock failed");
  }
  held.set(path, fd);
}
process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (let nl; (nl = buf.indexOf("\\n")) >= 0;) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    const [cmd, path, mode = "exclusive"] = line.split("\\t");
    if (cmd === "switch") { releaseAll(); if (path) take(path, mode); }
    else if (cmd === "add") take(path, mode);
    else if (cmd === "release") { const fd = held.get(path); if (fd !== undefined) { symbols.flock(fd, 8); closeSync(fd); held.delete(path); } }
    else if (cmd === "clear") releaseAll();
    process.stdout.write("ok\\n");
  }
});
process.stdout.write("ready\\n");
`;

async function spawnHolder() {
  const child = Bun.spawn([process.execPath, "-e", LOCK_HOLDER], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const reader = child.stdout.getReader(), decoder = new TextDecoder();
  let buf = "";
  const nextLine = async (): Promise<string> => {
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); return line; }
      const { value, done } = await reader.read();
      if (done) throw new Error("holder exited");
      buf += decoder.decode(value, { stream: true });
    }
  };
  expect(await nextLine()).toBe("ready");
  const send = async (line: string): Promise<void> => {
    await child.stdin.write(`${line}\n`);
    await child.stdin.flush();
    expect(await nextLine()).toBe("ok");
  };
  return {
    pid: child.pid,
    switchTo: (path: string, mode: "exclusive" | "shared" | "open" = "exclusive") => send(`switch\t${path}\t${mode}`),
    add: (path: string, mode: "exclusive" | "shared" | "open" = "exclusive") => send(`add\t${path}\t${mode}`),
    release: (path: string) => send(`release\t${path}`),
    clear: () => send("clear"),
    stop: async () => { child.kill(); await child.exited; },
  };
}

function makeConversation(root: string, n: number, lines?: Json[]) {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const lock = join(root, "presence", `${id}.lock`);
  const path = join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, "");
  if (lines !== undefined) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  }
  return { id, lock, path };
}

it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("names the pane's own record from its process lock, follows switches, caches hits, and rejects unsafe locks, helpers and side questions", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-own-")));
  const before = process.env["ANTIGRAVITY_APP_DATA_DIR"];
  process.env["ANTIGRAVITY_APP_DATA_DIR"] = root;
  forgetPresenceCache();
  const user = (text: string): Json => ({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const a = makeConversation(root, 1);
  const b = makeConversation(root, 2, [user("Second conversation")]);
  const side = makeConversation(root, 3, [user(`${BESIDE}\nQuick question`)]);
  const helperLine = makeConversation(root, 4, [{ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: "[Message] sender=parent content=do work" }]);
  const helperDb = makeConversation(root, 5, [user("Marked helper in sqlite")]);
  const redirected = makeConversation(root, 6);
  const hardlinked = makeConversation(root, 7);
  const external = join(root, "external.jsonl");
  writeFileSync(external, `${JSON.stringify(user("External file"))}\n`);
  mkdirSync(dirname(redirected.path), { recursive: true });
  symlinkSync(b.path, redirected.path);
  mkdirSync(dirname(hardlinked.path), { recursive: true });
  linkSync(external, hardlinked.path);
  const db = new Database(join(root, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT NOT NULL DEFAULT '', nesting_depth INTEGER NOT NULL DEFAULT 0, workspace_uris TEXT NOT NULL DEFAULT '[]', title TEXT NOT NULL DEFAULT '')");
  db.run("INSERT INTO conversation_summaries (conversation_id, parent_conversation_id, nesting_depth) VALUES (?, ?, 1)", [helperDb.id, b.id]);
  db.close();

  const holder = await spawnHolder();
  const running = (processes = [{ pid: holder.pid, argv: ["agy"] }]) => ({ folder: "/shop", processes, session: null });
  try {
    // left behind lock file on disk, process holds nothing
    expect(await records.own!(running(), [])).toBeNull();
    // exclusive lock held before transcript exists -> "" (unwritten conversation)
    await holder.switchTo(a.lock, "exclusive");
    expect(await records.own!(running(), [])).toBe("");
    // first message creates transcript -> immediately named without releasing the lock
    mkdirSync(dirname(a.path), { recursive: true });
    writeFileSync(a.path, `${JSON.stringify(user("First message"))}\n`);
    expect(await records.own!(running(), [])).toBe(a.path);

    // cache hit on Linux: repeated lookups do not re-scan /proc/<pid>/fd
    if (process.platform === "linux") {
      const scan = spyOn(fs, "opendirSync");
      try {
        for (let i = 0; i < 5; i++) expect(await records.own!(running(), [])).toBe(a.path);
        expect(scan).toHaveBeenCalledTimes(0);
        // opening a second exclusive lock invalidates cache immediately
        await holder.add(b.lock, "exclusive");
        expect(await records.own!(running(), [])).toBeUndefined();
        expect(scan).toHaveBeenCalledTimes(1);
        await holder.release(b.lock);
        expect(await records.own!(running(), [])).toBe(a.path);
      } finally { scan.mockRestore(); }
    }

    // switching conversation inside the same process (/resume, /clear)
    await holder.switchTo(b.lock, "exclusive");
    expect(await records.own!(running(), [])).toBe(b.path);
    // open-only, shared, two locks, redirected (symlink / hardlink) -> never trusted
    await holder.switchTo(b.lock, "open");
    expect(await records.own!(running(), [])).toBeUndefined();
    await holder.switchTo(b.lock, "shared");
    expect(await records.own!(running(), [])).toBeUndefined();
    await holder.switchTo(a.lock, "exclusive");
    await holder.add(b.lock, "exclusive");
    expect(await records.own!(running(), [])).toBeUndefined();
    await holder.switchTo(redirected.lock, "exclusive");
    expect(await records.own!(running(), [])).toBeUndefined();
    await holder.switchTo(hardlinked.lock, "exclusive");
    expect(await records.own!(running(), [])).toBeUndefined();

    // deleted lock on Linux -> never trusted
    if (process.platform === "linux") {
      const del = makeConversation(root, 8, [user("Deleted lock")]);
      await holder.switchTo(del.lock, "exclusive");
      expect(await records.own!(running(), [])).toBe(del.path);
      rmSync(del.lock);
      expect(await records.own!(running(), [])).toBeUndefined();
    }

    // side question (BESIDE) and helpers (SYSTEM_MESSAGE or DB parent) -> never taken by own() or of()
    for (const skip of [side, helperLine, helperDb]) {
      await holder.switchTo(skip.lock, "exclusive");
      expect(await records.own!(running(), [])).toBeUndefined();
    }
    const listed = await records.of(running([]));
    for (const skip of [side, helperLine, helperDb, redirected, hardlinked]) expect(listed).not.toContain(skip.path);
    expect(listed).toContain(a.path);
    expect(listed).toContain(b.path);

    // process gone -> undefined (no stale cache hit)
    await holder.switchTo(b.lock, "exclusive");
    expect(await records.own!(running(), [])).toBe(b.path);
    await holder.stop();
    expect(await records.own!(running(), [])).toBeUndefined();
    expect(await records.own!(running([]), [])).toBeUndefined();
  } finally {
    await holder.stop().catch(() => {});
    forgetPresenceCache();
    if (before === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"]; else process.env["ANTIGRAVITY_APP_DATA_DIR"] = before;
    rmSync(root, { recursive: true, force: true });
  }
});

it("resolves and caches macOS locks via lsof + O_SHLOCK probe", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-darwin-")));
  forgetPresenceCache();
  try {
    const a = makeConversation(root, 1, [{ step_index: 0, type: "USER_INPUT", content: "hi" }]);
    const st = statSync(a.lock, { bigint: true });
    const rec = `9\ntREG\nD0x${st.dev.toString(16)}\ni${st.ino}\nn${a.lock}`;
    // ignores unnamed NPOLICY, rejects unnamed regular file
    expect(await darwinLocks(42, async () => ["p42", "3\ntNPOLICY\nn"], () => true)).toEqual([]);
    expect(await darwinLocks(42, async () => ["p42", "3\ntNPOLICY\nn", "4\ntREG\nn"], () => true)).toBeNull();
    let lsofCalls = 0, locked = true, now = 1_000, sole = true;
    const list = async (args: string[]) => {
      lsofCalls++;
      if (args[0] === "--") return sole ? ["p42", rec] : ["p42", rec, "p99\n10\ntREG\nn" + a.lock];
      return ["p42", rec];
    };
    const hooks = { identity: () => "darwin:100", list, exclusive: () => locked, now: () => now };
    expect(await darwinLock(42, hooks)).toEqual({ status: "one", lock: a.lock, alive: true });
    expect(lsofCalls).toBe(2);
    // cached hit within TTL does not spawn lsof
    now = 2_000;
    expect(await darwinLock(42, hooks)).toEqual({ status: "one", lock: a.lock, alive: true });
    expect(lsofCalls).toBe(2);
    // releasing lock invalidates cache immediately
    locked = false;
    expect(await darwinLock(42, hooks)).toEqual({ status: "unknown", alive: true });
    // second opener is ambiguous
    locked = true; sole = false;
    expect(await darwinLock(42, hooks)).toEqual({ status: "unknown", alive: true });
  } finally {
    forgetPresenceCache();
    rmSync(root, { recursive: true, force: true });
  }
});

it("resolves and caches Windows locks via named session and Restart Manager holders", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-win-")));
  forgetPresenceCache();
  try {
    const a = makeConversation(root, 1, [{ step_index: 0, type: "USER_INPUT", content: "one" }]);
    const b = makeConversation(root, 2, [{ step_index: 0, type: "USER_INPUT", content: "two" }]);
    const unwritten = makeConversation(root, 3);
    expect(namedSession(a.id, ["agy.exe"])).toBe(a.id);
    expect(namedSession(null, ["agy.exe", "--conversation", a.id])).toBe(a.id);
    expect(namedSession(null, ["agy.exe", `--conversation=${a.id}`])).toBe(a.id);
    expect(namedSession(null, ["agy.exe", "-r", a.id])).toBe(a.id);
    expect(namedSession(a.id, ["agy.exe", "--conversation", b.id])).toBeNull();
    expect(namedSession(null, ["agy.exe", "--", "--conversation", a.id])).toBeNull();
    expect(namedSession("not-a-uuid", ["agy.exe"])).toBeNull();

    const born = 1_798_000_000_000, filetime = BigInt(born + 11_644_473_600_000) * 10_000n;
    let open = [{ lock: a.lock, pid: 1003, started: filetime }], asks = 0, now = 10_000, currentBorn: number | undefined = born;
    const hooks = {
      findAgy: () => ({ pid: 1003, born, argv: ["agy.exe"] }),
      started: () => currentBorn,
      fileUsers: (paths: readonly string[]) => { asks++; return open.filter((entry) => paths.includes(entry.lock)).map(({ pid, started }) => ({ pid, started })); },
      now: () => now,
    };
    const run = (session: string | null) => windowsLock({ processes: [{ pid: 1003, argv: ["agy.exe"] }], session }, root, hooks);
    expect(run(a.id)).toEqual({ status: "one", lock: a.lock });
    const firstAsks = asks;
    // cache hit avoids Restart Manager query within TTL
    now = 12_000;
    expect(run(a.id)).toEqual({ status: "one", lock: a.lock });
    expect(asks).toBe(firstAsks);
    // switching session invalidates cache immediately; second open lock rejects
    open = [{ lock: a.lock, pid: 1003, started: filetime }, { lock: b.lock, pid: 1003, started: filetime }];
    expect(run(b.id)).toEqual({ status: "unknown" });
    // single open lock on b succeeds
    open = [{ lock: b.lock, pid: 1003, started: filetime }];
    expect(run(b.id)).toEqual({ status: "one", lock: b.lock });
    // another holder or unwritten ledger or dead process rejects
    now = 20_000;
    open = [{ lock: b.lock, pid: 1003, started: filetime }, { lock: b.lock, pid: 2003, started: filetime }];
    expect(run(b.id)).toEqual({ status: "unknown" });
    open = [{ lock: unwritten.lock, pid: 1003, started: filetime }];
    expect(run(unwritten.id)).toEqual({ status: "unknown" });
    open = [{ lock: a.lock, pid: 1003, started: filetime }];
    currentBorn = born + 1000;
    expect(run(a.id)).toEqual({ status: "unknown" });
  } finally {
    forgetPresenceCache();
    rmSync(root, { recursive: true, force: true });
  }
});
