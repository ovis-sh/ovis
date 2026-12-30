/**
 * Which conversation the chat of a Claude pane shows, in generated scenes of one terminal: where its own Claude runs, what that and the
 * programs inside it tell herdr and in which order, and what stands on the screen. What Claude writes down is there as files, and the
 * processes run; only the runtime, and the process table of Windows, are stand-ins.
 */
import { afterAll, afterEach, beforeAll, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chats, nameOf } from "../../../packages/api/chats.ts";
import type { Runtime } from "../../../packages/api/runtime.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { claudeProjectDir, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import * as agentProcesses from "../agents/common/agent-processes.ts";
import * as core from "../herdr-core/runtime.ts";
import * as herdr from "../herdr/client.ts";
import * as served from "../runtime/capabilities.ts";
import { proving } from "./next-held.ts";

interface Process { pid: number; argv: string[] }
const isLinux = process.platform === "linux", NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"], before = NAMES.map((name) => process.env[name]), running: number[] = [];
let root = "", count = 0;
/** Programs that stand in for a Claude, for what starts one, and for the `hc attach` of another terminal. Of a script also the number of its Claude. */
let front = 0, beside = 0, viewer = 0, script: number[] = [], ownStore: number[] = [];

const start = (pid: number): string => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19]!;
/** One that waits, once it stands there with what it was given: its number, and the one that it says first. */
async function waits(env: Record<string, string> = {}, command = "echo $$; read -r line"): Promise<[number, number]> {
  const one = Bun.spawn(["bash", "-c", command], { env: { PATH: process.env["PATH"] ?? "", HOME: root, ...env }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  running.push(one.pid);
  const said = Number(new TextDecoder().decode((await one.stdout.getReader().read()).value));
  running.push(said);
  return [one.pid, said];
}
/** A script that stays in front of its Claude. */
const launches = (env: string, more = ""): string => `exec 3<&0; ${more} (${env} exec -a claude bash -c 'echo $$; read -r line' <&3) & wait`;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "claude-panes-")));
  for (const name of NAMES) delete process.env[name];
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  forgetClaudeSessions();
  if (!isLinux) return;
  [[front], [beside], [viewer], script, ownStore] = await Promise.all([
    waits(), waits(), waits({ XDG_RUNTIME_DIR: "/run/user/1000", XDG_CONFIG_HOME: "/nonexistent/config" }),
    waits({}, launches("", "(exec -a claude bash -c 'read -r line' -p 'Name this session' <&3) &")), waits({}, launches(`CLAUDE_CONFIG_DIR='${join(root, "stores", "of the script")}'`)),
  ]);
});
afterEach(() => { mock.restore(); setSystemTime(); });
afterAll(() => {
  forgetClaudeSessions();
  for (const pid of running) try { process.kill(pid, "SIGKILL"); } catch { /* it has ended */ }
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

/** A new conversation, in which nobody has said anything. By the first eight letters it is told from every other one, as Claude names a job by them. */
const talk = (): string => `${(++count).toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`;
const words = (of: string, turns: number): string[] => Array.from({ length: turns }, (_, at) => [`What does part ${at} of ${of} say?`, `Part ${at} of ${of} names three late ships and a pilot.`]).flat();
/** What Claude writes in one home, of one folder. */
const store = (at: string, cwd: string) => {
  const folder = join(at, "projects", claudeProjectDir(cwd)), path = (id: string): string => join(folder, `${id}.jsonl`);
  for (const name of [folder, join(at, "sessions")]) mkdirSync(name, { recursive: true });
  return {
    name: (id: string): string => nameOf(path(id)),
    write: (id: string, said: readonly string[], entrypoint = "cli", ...more: object[]) => writeFileSync(path(id), [
      ...said.map((text, n) => ({ type: n % 2 ? "assistant" : "user", sessionId: id, cwd, entrypoint, uuid: `${id}-${n}`, parentUuid: n ? `${id}-${n - 1}` : null, timestamp: "2026-12-30T10:00:00.000Z", message: { role: n % 2 ? "assistant" : "user", content: [{ type: "text", text }] } })), ...more,
    ].map((line) => `${JSON.stringify(line)}\n`).join("")),
    note: (pid: number, procStart: string, fields: object) => writeFileSync(join(at, "sessions", `${pid}.json`), JSON.stringify({ pid, cwd, procStart, kind: "interactive", ...fields })),
  };
};

const rule = "─".repeat(60), box = [rule, "❯ ", rule, "  ? for shortcuts"];
/** The screen of a Claude in which this was said, and under it what one of its tools printed. */
const screen = (said: readonly string[], printed: readonly string[] = []): string => [" ▐▛███▛█   Claude Code v2.1.357", "▝▜██████▀  Opus 5.6", "", ...said.flatMap((text, n) => [`${n % 2 ? "●" : "❯"} ${text}`, ""]), ...printed.map((text) => `  ⎿  ${text}`), ...box].join("\n");
const filled = [...Array.from({ length: 60 }, (_, at) => `row ${at} of a long output that nobody wrote down yet`), ...box].join("\n");

interface Now { folder: string; processes: Process[]; terminal: string; report?: string | undefined; busy?: boolean; turn: number }
/** The runtime of the server over one pane, which stands as `now` says. */
function over(kind: Runtime["kind"], now: Now): Runtime {
  const none = (): never => { throw new Error("Only looks"); };
  spyOn(served, "capabilities").mockReturnValue(kind === "herdr-core" ? served.HERDR_CORE : served.HERDR);
  return proving({
    kind, read: none, open: none, change: none, watched: none, seen: none, type: none, screen: async () => now.terminal, history: async () => now.terminal,
    state: async () => ({ agent: "claude", status: now.busy ? "working" : "idle", mark: `${now.turn}`, since: 1 }),
    running: async () => ({ folder: now.folder, processes: now.processes, session: now.report ?? null, ...now.report && { report: { agent: "claude", source: "herdr:claude", kind: "id", value: now.report } } }),
  });
}
/** What the page shows, and whether a message that is written for that goes into the terminal. */
async function shown(chats: Chats) {
  const { from, conversation, entries } = await chats.read("p", { once: true });
  return { from, conversation, isEmpty: entries.length === 0, takes: conversation !== null && !await chats.hasLeft("p", conversation) };
}
type Shown = Awaited<ReturnType<typeof shown>>;
/** What was written for the `page` of before goes nowhere once the terminal is in another conversation: at every other step it comes in before the page has looked again. */
async function refuses(chats: Chats, step: number, page: string | null, own: string | null): Promise<void> {
  if (step % 2 === 1 && page !== null && page !== own) expect([step, page, await chats.hasLeft("p", page)]).toEqual([step, page, true]);
}
const certain = (conversation: string, isEmpty = false): Shown => ({ from: "record", conversation, isEmpty, takes: true });

const SHELL: Process = { pid: 73_244, argv: ["C:\\Program Files\\PowerShell\\7\\pwsh.exe"] }, EXE = "C:\\Users\\demo\\.local\\bin\\claude.exe", BEGAN = 1_793_000_000_000;
const row = (pid: number, parent: number, path: string, more = "") => ({ pid, parent, path, commandLine: `"${path}"${more}`, started: BEGAN + pid });
const fileTime = (ms: number): string => String((BigInt(ms) + 11_644_473_600_000n) * 10_000n);
/** Where the pane's own Claude runs, and what the runtime names of that. */
const PLACES: Readonly<Record<string, () => { kind: Runtime["kind"]; processes: Process[]; pid: number; at?: string; elsewhere?: true; table?: ReturnType<typeof row>[] }>> = {
  "in front": () => ({ kind: "herdr", processes: [{ pid: front, argv: ["claude"] }], pid: front }),
  "in front, on herdr-core": () => ({ kind: "herdr-core", processes: [{ pid: front, argv: ["claude"] }], pid: front }),
  "in front, and a hook runs `claude -p`": () => ({ kind: "herdr", processes: [{ pid: front, argv: ["claude"] }, { pid: beside, argv: ["claude", "-p", "Name this session"] }], pid: front }),
  "behind a script with a store of its own, on herdr-core": () => ({ kind: "herdr-core", processes: [{ pid: ownStore[0]!, argv: ["bash", "/home/u/bin/claude-work"] }], pid: ownStore[1]!, at: join(root, "stores", "of the script") }),
  "behind a script, and a hook runs `claude -p`, on herdr-core": () => ({ kind: "herdr-core", processes: [{ pid: script[0]!, argv: ["bash", "/home/u/bin/claude-dev"] }], pid: script[1]! }),
  "in the terminal that `hc attach` shows in another folder": () => ({ kind: "herdr-core", processes: [{ pid: viewer, argv: ["/usr/local/bin/hc", "attach", "t5"] }], pid: front, elsewhere: true }),
  "below a shell of Windows": () => ({ kind: "herdr", processes: [SHELL], pid: 73_310, table: [row(73_244, 900, SHELL.argv[0]!), row(73_310, 73_244, EXE), row(73_311, 73_310, EXE, " -p \"Name this session\"")] }),
  "below a claude.exe that only starts it, on herdr-core of Windows": () => ({ kind: "herdr-core", processes: [SHELL], pid: 73_310, table: [row(73_244, 900, SHELL.argv[0]!), row(73_309, 73_244, EXE), row(73_310, 73_309, EXE)] }),
};
/** One look at the pane: which of its conversations it is in by now, how much was said in that at least, what stands on the screen, and whose word herdr has. */
const moment = fc.record({
  talk: fc.nat({ max: 1 }), turns: fc.nat({ max: 2 }), busy: fc.boolean(), shows: fc.constantFrom("its words", "a long output", "what a child said too"),
  told: fc.constantFrom("nothing", "its own", "a child's", "one that is written nowhere", "an earlier one"),
});

it.skipIf(!isLinux)("shows the conversation that the pane's own Claude is in, wherever that runs, whatever else tells herdr of itself, says the same or fills the screen (#3264, #3023, #2903, #3047)", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!, once = { talk: 0, turns: 1, busy: false, shows: "its words", told: "nothing" } as const;
  let rows: ReturnType<typeof row>[] = [];
  spyOn(core, "coreSocketPath").mockReturnValue("/run/user/1000/herdr-core/default.sock");
  spyOn(agentProcesses, "recentProcessTable").mockImplementation(async () => rows);
  spyOn(herdr, "herdrRpc").mockImplementation((async (_: string, { pane_id }: { pane_id: string }) => ({ process_info: { pane_id, shell_pid: 1, foreground_processes: pane_id === "t5" ? [{ pid: front, name: "claude", argv: ["claude"] }] : [] } })) as unknown as typeof herdr.herdrRpc);
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(PLACES)), fc.array(moment, { minLength: 1, maxLength: 3 }), async (where, moments) => {
    const { kind, processes, pid, at = join(root, ".claude"), elsewhere, table } = PLACES[where]!(), cwd = `/work/${count}`, claude = store(at, cwd);
    rows = table ?? [];
    const talks = [talk(), talk()], turns = [0, 0], child = talk(), earlier = talk(), now: Now = { folder: elsewhere ? "/elsewhere" : cwd, processes, terminal: "", turn: 0 }, runtime = over(kind, now), chats = new Chats(runtime);
    claude.write(child, words("the child", 1), "sdk-cli");
    // it ended on the same words
    claude.write(earlier, words("talk 0", 2));
    if (table) Object.defineProperty(process, "platform", { value: "win32" });
    try {
      let page: string | null = null;
      for (const [step, next] of moments.entries()) {
        const own = talks[next.talk]!, said = words(`talk ${next.talk}`, turns[next.talk] = Math.max(turns[next.talk]!, next.turns)), told = { "nothing": undefined, "its own": own, "a child's": child, "one that is written nowhere": talk(), "an earlier one": earlier }[next.told];
        claude.note(pid, table ? fileTime(BEGAN + pid) : start(pid), { sessionId: own });
        if (said.length > 0) claude.write(own, said);
        Object.assign(now, { turn: now.turn + 1, busy: next.busy, report: kind === "herdr" ? told : undefined, terminal: said.length > 0 && next.shows === "a long output" ? filled : screen(said, next.shows === "what a child said too" && said.length > 0 ? words("the child", 1) : []) });
        await refuses(chats, step, page, claude.name(own));
        for (const look of [chats, new Chats(runtime)]) expect(await shown(look)).toEqual(certain(claude.name(own), said.length === 0));
        page = claude.name(own);
      }
    } finally { Object.defineProperty(process, "platform", platform); }
  }), { numRuns: 50, examples: [
    ["below a shell of Windows", [{ ...once, told: "a child's" }]], ["behind a script with a store of its own, on herdr-core", [once]], ["in the terminal that `hc attach` shows in another folder", [once]],
    ["below a shell of Windows", [{ ...once, shows: "a long output" }]], ["below a claude.exe that only starts it, on herdr-core of Windows", [{ ...once, turns: 2 }]],
  ] });
});
