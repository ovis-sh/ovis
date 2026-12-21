import { afterAll, describe, expect, it, mock } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tempFolders } from "../packages/protocol/fs-test-helpers.ts";
import { OvisError, type LiveSession, type NativeTask, type TaskAgent } from "../packages/sdk/core.ts";
import { hostEnv } from "./native-matrix-host.ts";
import { planCells, runTaskMatrix, SCENARIOS, type MatrixClient, type MatrixHost, type Runtime, type TaskMatrixPorts } from "./native-matrix.ts";

const folder = tempFolders("matrix-");
afterAll(folder.removeAll);
/** Lets a cell's own time limit pass between two of its reads. */
const poll = () => Bun.sleep(1);
const SECRET = "do-not-print";
const given = "http://127.0.0.1:7419";

interface Pane { id: string; workspace: string; agent: TaskAgent | null }
interface Row { mode: string; agent?: string; scenario?: string; runtime?: string; result?: string; ok?: boolean | null; state?: string | null; reason?: string; [key: string]: unknown }

/** A host whose workers do what their prompt asks, except for the one fault a test names. */
function fakeHost(events: string[], fault: string): MatrixHost {
  const panes: Pane[] = [];
  const tasks: NativeTask[] = [];
  const keys = new Map<string, string>();
  const prompts = new Map<string, string>();
  const uploads = new Map<string, string>();
  const remembered = new Map<string, string>();
  let made = 0;
  const update = (id: string, patch: Partial<NativeTask>): NativeTask => {
    const at = tasks.findIndex(task => task.id === id);
    if (at < 0) throw new OvisError({ kind: "not_found", code: "task_missing", message: SECRET });
    return tasks[at] = { ...tasks[at]!, ...patch };
  };
  const pane = (workspace: string, agent: TaskAgent | null) => {
    const row = { id: "p" + ++made, workspace, agent };
    panes.push(row);
    return row;
  };
  const scratch = folder();
  /** The worker's turn. */
  const act = (id: string): NativeTask => {
    const task = update(id, {});
    const prompt = prompts.get(id)!;
    if (task.state !== "opening" && task.state !== "working") return task;
    if (fault === "trust") return update(id, { state: "needs_terminal", reason: "task_folder_trust" });
    if (fault === "slow_start") return update(id, { state: "needs_terminal", reason: "task_target_unconfirmed" });
    const live = { state: "working" as const, delegationId: "d-" + id };
    if (fault === "silent") return update(id, live);
    const command = /touch '([^']+)'/.exec(prompt)?.[1];
    if (command) {
      if (fault !== "no_question") return update(id, { ...live, waiting: true });
      writeFileSync(command, "");
      return update(id, { ...live, state: "done" });
    }
    if (prompt.includes("whole numbers")) return update(id, fault === "quick" ? { ...live, state: "done" } : live);
    if (fault === "asks") return update(id, { ...live, waiting: true });
    const report = (summary: string, outcome: "completed" | "blocked" = "completed") =>
      update(id, { ...live, state: "done", report: { outcome, summary: fault === "wrong_report" ? "other" : summary, artifacts: [] } });
    const kept = /Remember the code (\S+)/.exec(prompt)?.[1];
    if (kept) { remembered.set(task.to!, kept); return report("kept"); }
    if (prompt.includes("previous request")) return report(fault === "forgot" ? "I do not know" : remembered.get(task.to!)!);
    const code = /exactly this summary: (\S+)/.exec(prompt)![1]!;
    const base64 = /"base64":"([^"]+)"/.exec(prompt)?.[1];
    if (!base64) return report(code);
    uploads.set(id, base64);
    const bytes = Buffer.from(base64, "base64");
    const done = report(code, "blocked");
    return update(id, { report: { ...done.report!, artifacts: ["matrix.txt"],
      uploads: [{ path: "matrix.txt", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }] } });
  };
  const begin = (input: { from: string; key: string; agent: TaskAgent; prompt: string; to?: string }): NativeTask => {
    const known = keys.get(input.key);
    if (known && fault !== "replays") return update(known, {});
    const from = panes.find(row => row.id === input.from)!;
    const to = input.to ?? pane(from.workspace, input.agent).id;
    const id = crypto.randomUUID();
    tasks.push({ id, from: input.from, to, agent: input.agent, workspaceId: from.workspace, state: "opening", createdAt: 1, updatedAt: 1 });
    keys.set(input.key, id);
    prompts.set(id, input.prompt);
    return update(id, {});
  };
  const client: MatrixClient = {
    terminals: { list: async () => {
      if (fault === "dirty") return [{ pane_id: "theirs", workspace_id: "theirs" }] as never;
      return panes.map(row => ({ pane_id: row.id, workspace_id: row.workspace })) as never;
    } },
    workspaces: {
      async create(options) {
        expect(options).toMatchObject({ agent: null });
        const workspace = "w" + ++made;
        events.push("create " + workspace);
        return { workspace_id: workspace, pane_id: pane(workspace, null).id, agent_started: false };
      },
      async createTab(workspace, options) {
        expect(Object.keys(options!.agent!)).toEqual(["kind"]);
        const opened = pane(workspace, options!.agent!.kind as TaskAgent);
        return { workspace_id: workspace, pane_id: opened.id, agent_started: true } as never;
      },
      async close(workspace) {
        events.push("close " + workspace);
        if (fault === "close_fails") throw new Error(SECRET);
        for (const row of panes.filter(item => item.workspace === workspace)) panes.splice(panes.indexOf(row), 1);
        return { ok: true };
      },
    },
    sessions: {
      list: async () => panes.filter(row => row.agent).map((row): LiveSession => ({
        paneId: row.id, terminalId: "t-" + row.id, workspaceId: row.workspace, tabId: row.id, agent: row.agent, label: null, session: null, targetRefusal: null,
        status: fault === "blocked" ? "blocked" : "idle", target: { machineId: "local", paneId: row.id, binding: SECRET },
      })),
      get: () => ({ read: async () => { throw new Error(SECRET); } }),
    },
    tasks: {
      async start(input) {
        events.push("start " + input.key);
        if (fault === "lost_start") throw new OvisError({ kind: "outcome_unknown", code: "unreachable", message: SECRET });
        return begin(input);
      },
      async assign(input) { events.push("assign " + input.key); return begin(input); },
      list: async () => [...tasks],
      read: async id => act(id),
      wait: async (id, options) => { options?.signal?.throwIfAborted(); return act(id); },
      async cancel(id, { by }) {
        const task = update(id, {});
        expect(by).toBe(task.from);
        return update(id, { state: task.state === "opening" ? "cancelled" : fault === "cancel_lies" ? "cancelled" : "released" });
      },
      artifact: async (id, path) => ({ path, base64: fault === "wrong_artifact" ? "b2sK" : uploads.get(id)! }),
      report: async () => { throw new Error("the runner never reports for a worker"); },
    },
  };
  return {
    client, folder: "/work", scratch, runtime: async () => fault === "wrong_runtime" ? "other" : undefined,
    async restart() {
      events.push("restart");
      for (const task of tasks) if (["opening", "working"].includes(task.state)) update(task.id, { state: "unknown", reason: fault === "restart_lies" ? "done" : "host_restarted" });
    },
    async close() { events.push("close host"); return fault === "leaves" ? "kept folder" : null; },
  };
}

async function matrix(args: string[], fault = "", options: Partial<TaskMatrixPorts> & { url?: string; stop?: AbortController } = {}) {
  const { url, stop = new AbortController(), ...ports } = options;
  const rows: Row[] = [];
  const events: string[] = [];
  const code = await runTaskMatrix(args, url, {
    installed: () => true, unsupported: () => null, runtimeInstalled: () => true, pause: () => Promise.resolve(),
    open: async (runtime: Runtime, at) => {
      events.push(`open ${runtime}` + (at ? " " + at : ""));
      if (fault === "no_host") throw new Error(SECRET);
      const host = fakeHost(events, fault);
      return { ...host, runtime: async signal => await host.runtime(signal) ?? runtime };
    },
    emit: row => rows.push(row as Row),
    ...ports,
  }, stop.signal);
  expect(JSON.stringify(rows)).not.toContain(SECRET);
  return { code, rows, events, cells: rows.filter(row => row.mode === "cell"), summary: rows.at(-1)! };
}
const one = (scenario: string, agent = "codex", runtime = "herdr") => ["--live", "--agent", agent, "--scenario", scenario, "--runtime", runtime];

describe("the plan", () => {
  it("is 48 cells by default, opens nothing without --live and takes any subset once", async () => {
    const all = await matrix([]);
    expect([all.code, all.events, all.cells]).toEqual([0, [], []]);
    expect(all.rows).toEqual([expect.objectContaining({ mode: "preflight", cells: 48, cellsRun: 0, host: "own" })]);
    expect(planCells(["--scenario", "cancel,start", "--agent", "pi,agy", "--runtime", "herdr-core"])?.cells).toEqual([
      { agent: "agy", scenario: "start", runtime: "herdr-core" }, { agent: "agy", scenario: "cancel", runtime: "herdr-core" },
      { agent: "pi", scenario: "start", runtime: "herdr-core" }, { agent: "pi", scenario: "cancel", runtime: "herdr-core" }]);
    for (const args of [["--agent"], ["--agent", "gemini"], ["--agent", "pi,pi"], ["--agent", ""], ["--live", "--live"],
      ["--agent", "pi", "--agent", "agy"], ["--runtime", "hc"], ["--yolo"], ["pi"]]) {
      const refused = await matrix(["--live", ...args]);
      expect([refused.code, refused.events]).toEqual([2, []]);
    }
  });

  it("opens no host for an address that is not a disposable loopback one", async () => {
    for (const url of ["http://localhost:7419", "http://127.1:7419", "http://127.0.0.1", "http://elsewhere:7419", `http://${SECRET}@127.0.0.1:7419`,
      given + "/a", "http://127.0.0.1:7421", "http://127.0.0.1:7317"]) {
      const { code, events } = await matrix(one("start"), "", { url });
      expect([url, code, events]).toEqual([url, 1, []]);
    }
    expect((await matrix(["--live"], "", { url: given })).rows[0]).toMatchObject({ reason: "one_runtime_per_host" });
  });
});

describe("a live run", () => {
  it("passes all 48 cells, each in a workspace of its own that it closes, and closes each host", async () => {
    const { code, cells, summary, events } = await matrix(["--live"]);
    expect(cells.filter(cell => !cell.ok)).toEqual([]);
    expect([code, cells.length, summary["passed"], summary["skipped"]]).toEqual([0, 48, 48, 0]);
    expect(new Set(cells.map(cell => [cell.agent, cell.scenario, cell.runtime].join())).size).toBe(48);
    const names = (word: string) => events.filter(event => event.startsWith(word + " w"));
    expect(names("close").map(name => name.slice(6))).toEqual(names("create").map(name => name.slice(7)));
    expect(events.filter(event => /^(open|close host)/.test(event))).toEqual(["open herdr", "close host", "open herdr-core", "close host"]);
    expect(summary["table"]).toMatchObject({ "herdr-core": { pi: { restart: "pass" } } });
    const last = (scenario: string) => cells.find(cell => cell.scenario === scenario);
    expect(last("cancel")).toMatchObject({ state: "released", before: "cancelled", after: "released" });
    expect(last("restart")).toMatchObject({ state: "unknown", deliveries: null });
    expect(last("approval")).toMatchObject({ state: "waiting", ok: true });
    expect(typeof last("start")!["durationMs"]).toBe("number");
  });

  it("names each broken promise and still runs the cells after it", async () => {
    const cases: [scenario: string, fault: string, reason: string][] = [
      ["start", "wrong_report", "wrong_report"], ["start", "asks", "waiting_for_person"], ["start", "trust", "task_folder_trust"],
      ["assign", "forgot", "conversation_lost"], ["assign", "blocked", "waiting_for_person"],
      ["approval", "no_question", "approval_not_requested"], ["approval", "slow_start", "task_target_unconfirmed"],
      ["report", "wrong_artifact", "wrong_artifact"], ["cancel", "cancel_lies", "wrong_state_after_delivery"], ["cancel", "quick", "task_done"],
      ["restart", "restart_lies", "wrong_state_after_restart"], ["restart", "replays", "replayed"],
    ];
    const results = await Promise.all(cases.map(async ([scenario, fault]) => (await matrix(one(scenario, "codex,agy"), fault))));
    expect(results.map(({ code, cells }) => [code, cells.length, cells[0]!.reason, cells[1]!.reason])).toEqual(cases.map(([, , reason]) => [1, 2, reason, reason]));
  });

  it("accepts a trust question as a worker that needs its person", async () => {
    expect((await matrix(one("approval"), "trust")).cells[0]).toMatchObject({ ok: true, state: "needs_terminal", asked: "task_folder_trust" });
  });

  it("tells a silent hang apart from other timeouts", async () => {
    const hang = async (scenario: string) => (await matrix(one(scenario), "silent", { cellMs: 30, pause: poll })).cells[0];
    expect(await Promise.all(["approval", "start"].map(hang))).toEqual([
      expect.objectContaining({ reason: "silent_hang", state: "working", ok: false }), expect.objectContaining({ reason: "timeout", state: "working", ok: false })]);
  });

  it("never sends an unconfirmed start again and goes on to the next cell", async () => {
    const { cells, events } = await matrix(one("start,report"), "lost_start");
    expect(cells.map(cell => cell.reason)).toEqual(["start_unconfirmed", "start_unconfirmed"]);
    const starts = events.filter(event => event.startsWith("start "));
    expect([starts.length, new Set(starts).size]).toEqual([2, 2]);
  });

  it("keeps unsupported apart from a failure and a pass", async () => {
    const { code, cells, events, summary } = await matrix(one("start", "codex,pi"), "", { unsupported: agent => agent === "pi" ? "pi_extension_missing" : null });
    expect(cells.find(cell => cell.agent === "pi")).toMatchObject({ result: "unsupported", ok: null, reason: "pi_extension_missing" });
    expect([code, summary["passed"], summary["failed"], summary["unsupported"]]).toEqual([0, 1, 0, 1]);
    expect(events.filter(event => event.startsWith("start "))).toHaveLength(1);
    const pointed = await matrix(one("restart,cancel"), "", { url: given });
    expect(pointed.events).toContain("open herdr " + given);
    expect(pointed.events).not.toContain("restart");
    expect(pointed.cells.map(cell => [cell.scenario, cell.result])).toEqual([["restart", "unsupported"], ["cancel", "pass"]]);
  });

  it("fails only the cells whose agent, runtime or host is missing, and starts nothing on a host that is in use", async () => {
    const agent = await matrix(one("start", "codex,agy"), "", { installed: name => name !== "agy" });
    expect(Object.fromEntries(agent.cells.map(cell => [cell.agent, cell.reason ?? "pass"]))).toEqual({ agy: "missing_command", codex: "pass" });
    const runtime = await matrix(one("start", "codex", "herdr,herdr-core"), "", { runtimeInstalled: name => name === "herdr-core" });
    expect(runtime.cells.map(cell => cell.reason ?? "pass")).toEqual(["missing_runtime", "pass"]);
    for (const [fault, reason] of [["no_host", "host_unavailable"], ["dirty", "host_not_empty"], ["wrong_runtime", "wrong_runtime"]] as const) {
      const { code, cells, events } = await matrix(one("start,cancel"), fault);
      expect([code, cells.map(cell => cell.reason)]).toEqual([1, [reason, reason]]);
      expect(events).toEqual(fault === "no_host" ? ["open herdr"] : ["open herdr", "close host"]);
    }
  });

  it("says what it could not clean up", async () => {
    const workspace = await matrix(one("start"), "close_fails");
    expect(workspace.cells[0]).toMatchObject({ ok: true, cleanup: "workspace_left" });
    const host = await matrix(one("start"), "leaves");
    expect([host.code, host.rows.find(row => row.mode === "cleanup")]).toEqual([1, { mode: "cleanup", runtime: "herdr", clean: false, reason: "kept folder" }]);
  });

  it("stops at an interrupt after closing what it opened", async () => {
    const stop = new AbortController();
    const { code, cells, events, summary } = await matrix(["--live"], "silent", { stop, pause: async () => stop.abort() });
    expect([code, cells.length, cells[0]!.reason, summary["skipped"]]).toEqual([1, 1, "interrupted", 47]);
    expect(events.slice(-2)).toEqual([expect.stringMatching(/^close w/), "close host"]);
  });
});

it("lets an attended person answer before the cell ends", async () => {
  const pause = mock(poll);
  const { cells } = await matrix([...one("start"), "--attended"], "asks", { cellMs: 30, pause });
  expect(pause.mock.calls.length).toBeGreaterThan(1);
  expect(cells[0]).toMatchObject({ reason: "timeout", state: "waiting" });
});

it("gives a disposable host's shells only its own address and sockets, whatever the runner's shell holds", () => {
  const base = { PATH: "/bin", HOME: "/home/me", CODEX_HOME: "/home/me/codex", HERDR_SOCKET: SECRET, HERDR_PANE_ID: SECRET, HC_SOCKET: SECRET, HC_SESSION: SECRET,
    HC_TERMINAL_ID: SECRET, OVIS_URL: SECRET, OVIS_TOKEN: SECRET, OVIS_STATE_DIR: SECRET, ANTHROPIC_API_KEY: SECRET, CLAUDECODE: SECRET, XDG_RUNTIME_DIR: SECRET };
  for (const runtime of ["herdr", "herdr-core"] as const) {
    const env = hostEnv(runtime, "/scratch", 4000, base);
    expect(Object.values(env)).not.toContain(SECRET);
    expect(env).toMatchObject({ HOME: "/home/me", CODEX_HOME: "/home/me/codex", OVIS_URL: "http://127.0.0.1:4000", PATH: "/scratch/bin:/bin" });
    const socket = env[runtime === "herdr" ? "HERDR_SOCKET_PATH" : "HC_SOCKET"];
    expect(socket?.startsWith("/scratch/run/")).toBe(true);
  }
  expect(SCENARIOS).toHaveLength(6);
});
