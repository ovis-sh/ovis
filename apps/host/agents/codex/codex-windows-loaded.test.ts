/** Which conversation a Codex pane on Windows shows when Codex's shared daemon, not the pane's own process, holds every thread. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as herdr from "../../herdr/client.ts";
import * as lockedFiles from "../../platform/windows-locked-files.ts";
import * as restartManager from "../../platform/windows-restart-manager.ts";
import * as windows from "../../platform/windows-processes.ts";
import { codexTranscriptPath } from "./codex.ts";
import { codexDisplayRollout } from "./codex-display.ts";
import { heldThreadIds } from "./codex-held-threads.ts";

const first = "01a29d88-1555-70c2-afc5-970e569b830e";
const second = "01a29d90-2666-7a11-8c04-1b2c3d4e5f60";
const third = "01a29d99-3777-7b22-9d15-2c3d4e5f6071";
// numbers no process on the machine that runs the test has
const TUI = 2147483640, DAEMON = 2147483641, OTHER = 2147483642, EXEC = 2147483643, OTHER_TUI = 2147483644;
const platform = process.platform;
const answer = (what: string) => `The nightly report failed because the ${what} job started before the import had finished, so I moved it one hour later.`;

let home: string, cwd: string, screen: string;
let rows: windows.ProcessRow[];
/** who has each file open, by its name, a lock file locked; undefined when Windows does not answer */
let open: Map<string, number[]> | undefined;
let asked: string[][];
let spies: { mockRestore(): void }[];

const filetime = (pid: number) => BigInt((rows.find((row) => row.pid === pid)?.started ?? 1) + 11_644_473_600_000) * 10_000n;
const lock = (id: string) => join(home, "thread-writer-locks", `${id}.lock`);
const rollout = (id: string) => join(home, "sessions", "2026", "12", "22", `rollout-2026-12-22T20-34-31-${id}.jsonl`);

interface Exchange { prompt: string; reply?: string; running?: true }
function thread(id: string, exchanges: Exchange[], { folder = cwd, loaded = true } = {}): void {
  const event = (payload: object) => ({ timestamp: "2026-12-22T12:00:00.000Z", type: "event_msg", payload });
  writeFileSync(rollout(id), [
    { timestamp: "2026-12-22T12:00:00.000Z", type: "session_meta", payload: { id, cwd: folder, source: "cli" } },
    ...exchanges.flatMap(({ prompt, reply, running }, at) => [
      event({ type: "task_started", turn_id: `${at}` }),
      event({ type: "item_completed", turn_id: `${at}`, item: { type: "UserMessage", content: [{ type: "text", text: prompt }] } }),
      { timestamp: "2026-12-22T12:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] } },
      ...reply === undefined ? [] : [{ timestamp: "2026-12-22T12:00:01.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] } }],
      ...running ? [] : [event({ type: "task_complete", turn_id: `${at}`, last_agent_message: reply ?? null })],
    ]),
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  using db = new Database(join(home, "state_5.sqlite"));
  db.query("DELETE FROM threads WHERE id = ?").run(id);
  db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli', ?)").run(id, rollout(id), folder, exchanges[0]?.prompt ?? "");
  if (!loaded) return;
  writeFileSync(lock(id), "");
  open!.set(`${id}.lock`, [DAEMON]);
}

/** The screen of Codex 0.179.0 on Windows (fixtures/codex-boxes-windows-80.txt), 100 columns wide. */
function drawn(exchanges: Exchange[], { bullet = "• ", footer = "  Worked for 4s • 3:35 PM" } = {}): string {
  const wrapped = (mark: string, text: string) => text.split("\n").flatMap((line) => line.match(/.{1,96}(?:\s|$)/gu) ?? [""])
    .map((line, at) => (at === 0 ? mark : line.trim() === "" ? "" : "  ") + line.trimEnd());
  return ["  >_ OpenAI Codex (v0.179.0)", "     C:\\work", "", "",
    ...exchanges.flatMap(({ prompt, reply }) => [...wrapped("› ", prompt), "", "", ...reply === undefined ? [] : [...wrapped(bullet, reply), "", ...footer === "" ? [] : [footer], "", ""]]),
    "› Ask Codex to do anything", "", "  stub default · C:\\work", "  ← for agents · ? for shortcuts"].join("\n");
}

const pane = { pane_id: "t1", terminal_id: "t1", workspace_id: "w1", tab_id: "w1:1", agent: "codex", agent_status: "idle", focused: false, revision: 0 } as HerdrPane;
async function shown(): Promise<string | null> {
  const found = await codexTranscriptPath("t1", cwd, home, [{ ...pane, cwd }]);
  return found?.path ?? null;
}

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-win-loaded-")));
  home = join(root, "codex");
  cwd = join(root, "work");
  for (const folder of [cwd, join(home, "thread-writer-locks"), join(home, "sessions", "2026", "12", "22")]) mkdirSync(folder, { recursive: true });
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, first_user_message TEXT)");
  db.close();
  rows = [
    { pid: TUI, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe", started: 1000 },
    { pid: DAEMON, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe app-server --listen unix:// --managed-daemon", started: 2000 },
    { pid: OTHER, parent: 1, path: "C:\\tools\\backup.exe", commandLine: "backup.exe", started: 3000 },
    { pid: EXEC, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe exec resume", started: 4000 },
    { pid: OTHER_TUI, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe -c model=o3", started: 5000 },
  ];
  open = new Map([["state_5.sqlite", [TUI, DAEMON]]]);
  asked = [];
  const users = async (paths: readonly string[]) => {
    asked.push([...paths]);
    return open === undefined ? null : [...new Set(paths.flatMap((path) => open!.get(path.split(/[\\/]/).at(-1)!) ?? []))].map((pid) => ({ pid, started: filetime(pid) }));
  };
  const codex = { pid: TUI, name: "codex.exe", argv: ["C:\\codex\\codex.exe"] };
  spies = [
    spyOn(herdr, "agentGet").mockImplementation(async () => ({ ...pane, cwd })),
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "t1", foreground_processes: [codex] })),
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ ...pane, text: screen, format: "text", source: "recent", truncated: false }) as Awaited<ReturnType<typeof herdr.paneRead>>),
    spyOn(windows, "tryWindowsProcessTable").mockImplementation(async () => rows.map((row) => ({ ...row }))),
    spyOn(windows, "windowsProcessStarted").mockImplementation((pid) => rows.find((row) => row.pid === pid)?.started),
    spyOn(restartManager, "windowsFileUsersAsync").mockImplementation(users),
    // the machine that runs the test refuses no read of a locked file: one somebody has open here is locked
    spyOn(lockedFiles, "windowsLockedFilesAsync").mockImplementation(async (folder) => open === undefined ? null
      : lockedFiles.windowsLockedFiles(folder, (path) => (open!.get(path.split(/[\\/]/).at(-1)!) ?? []).length > 0)),
  ];
  Object.defineProperty(process, "platform", { value: "win32" });
  windows.forgetWindowsProcessTable();
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  windows.forgetWindowsProcessTable();
  for (const spy of spies) spy.mockRestore();
  rmSync(join(home, ".."), { recursive: true, force: true });
});

describe("a pane on the shared daemon, two threads of one folder loaded", () => {
  const mine: Exchange = { prompt: "Why did the nightly report fail?", reply: answer("export") };
  const theirs: Exchange = { prompt: "Why did the weekly report fail?", reply: answer("backup") };
  beforeEach(() => {
    thread(first, [mine]);
    thread(second, [theirs]);
  });

  it("shows the one its screen shows, though their last replies differ in one word", async () => {
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
    screen = drawn([theirs]);
    expect(await shown()).toBe(rollout(second));
  });

  it("says it cannot tell when both gave the same reply", async () => {
    thread(second, [mine]);
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("follows a thread switched inside Codex, and shows none for a new one", async () => {
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
    // the picker draws the other conversation again below its own header
    screen = `${drawn([mine])}\n${drawn([theirs])}`;
    expect(await shown()).toBe(rollout(second));
    // /new: the daemon still has both, and this one said nothing yet
    screen = `${drawn([mine])}\n${drawn([])}`;
    expect(await shown()).toBeNull();
  });

  it("says it cannot tell for a short reply", async () => {
    thread(first, [{ prompt: "Fix the typo", reply: "Done." }]);
    thread(second, [{ prompt: "Fix the other typo", reply: "Done." }]);
    screen = drawn([{ prompt: "Fix the typo", reply: "Done." }]);
    expect(await shown()).toBeNull();
  });

  it("says it cannot tell when a thread of another folder gave the same reply", async () => {
    thread(third, [mine], { folder: "/elsewhere" });
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("says it cannot tell when Windows does not answer", async () => {
    screen = drawn([mine]);
    open = undefined;
    expect(await shown()).toBeNull();
  });

  it("does not wait for a turn a killed Codex left unfinished", async () => {
    thread(third, [{ prompt: "Rename the folder", running: true }]);
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
    open!.set(`${third}.lock`, []);
    expect(await shown()).toBe(rollout(first));
  });

  it("still waits for a turn another Codex runs", async () => {
    thread(second, [theirs, { prompt: "And now?", running: true }]);
    open!.set(`${second}.lock`, []);
    screen = drawn([mine]);
    expect(await shown(), "left by a crash").toBe(rollout(first));
    // the same file, locked again: Codex takes a lock file that is there without changing its time
    open!.set(`${second}.lock`, [OTHER_TUI]);
    screen = drawn([{ ...mine, reply: `${mine.reply} It runs at five now.` }]);
    expect(await shown()).toBeNull();
  });

  it("shows it beside a tab of another folder, and not when that one gave the same reply or runs a turn", async () => {
    const reply = "Three mails are left: the invoice of the printer, the holiday plan, and the reminder of the library.";
    thread(third, [{ prompt: "Which mails are left?", reply }], { folder: "/elsewhere" });
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
    thread(third, [{ prompt: "Which mails are left?", reply }, { prompt: "And now?", running: true }], { folder: "/elsewhere" });
    expect(await shown()).toBeNull();
  });

  it("shows a tab's conversation while a codex exec runs beside it, however many do", async () => {
    screen = drawn([mine]);
    thread(third, [{ prompt: "Count the files", running: true }], { folder: "/elsewhere" });
    open!.set(`${third}.lock`, [EXEC]);
    expect(await shown(), "one in another folder").toBe(rollout(first));
    thread(third, [{ prompt: "Count the files", running: true }]);
    open!.set(`${third}.lock`, [EXEC]);
    expect(await shown(), "one in this folder").toBe(rollout(first));
    for (let at = 0; at < 40; at++) {
      const run = third.replace(/..$/, `${at + 10}`);
      thread(run, [{ prompt: `Count to ${at}`, running: true }], { folder: "/elsewhere" });
      open!.set(`${run}.lock`, [EXEC]);
    }
    expect(await shown(), "forty more").toBe(rollout(first));
  });

  it("takes a thread another Codex of this home has, as on Linux and macOS: only the screen says whose it is", async () => {
    open!.set(`${first}.lock`, [OTHER_TUI]);
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
  });

  it("does not take a thread for a codex exec run's that another program may have, or that Windows does not answer for", async () => {
    const exec = async () => (await heldThreadIds(home))!.get(first)!.exec;
    open!.set(`${first}.lock`, [EXEC]);
    expect(await exec()).toBe(true);
    open!.set(`${first}.lock`, [EXEC, OTHER]);
    expect(await exec()).toBe(false);
    open!.set(`${first}.lock`, [EXEC]);
    rows.find((row) => row.pid === EXEC)!.commandLine = "codex.exe";
    windows.forgetWindowsProcessTable();
    asked = [];
    expect(await exec()).toBe(false);
    expect(asked, "nobody is asked for without a codex exec run").toEqual([]);
  });

  it("gives up above the 32 threads that are weighed", async () => {
    for (let at = 0; at < 31; at++) thread(third.replace(/..$/, `${at + 10}`), [{ prompt: `Count to ${at}`, reply: answer(`copy number ${at}`) }]);
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("follows the same rule where Chat reads the screen itself", async () => {
    const found = async () => (await codexDisplayRollout({ ...pane, cwd }, null, home))?.path ?? null;
    screen = drawn([mine]);
    expect(await found()).toBe(rollout(first));
    open!.set(`${first}.lock`, []);
    expect(await found()).toBeNull();
  });
});
