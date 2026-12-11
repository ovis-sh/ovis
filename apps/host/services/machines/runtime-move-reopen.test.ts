import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneInfo, PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { beginPersonResume } from "../../panes/session-resume.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";
import { moveLockPath } from "./runtime-move-lock.ts";
import { journalPath, readJournal, runMove, type MoveDestination, type MoveJournal, type MoveSource } from "./runtime-move-run.ts";
import { copyOnCore } from "./runtime-move-reopen.ts";
import type { MovedTerminal } from "./runtime-move-previous.ts";

const MOVE = "m1";
const live = (address: string, front: MovedTerminal["foreground"], labels: Record<string, string> = { "ovis.move": MOVE }): MovedTerminal =>
  ({ address, argv: ["/bin/bash"], created_ms: 1, cwd: "/w", pid: 10, foreground: front, labels, state: "live" });
const shellFront = { pid: 10, name: "bash", argv: ["/bin/bash"], cwd: "/w" };

describe("copyOnCore", () => {
  it("is running only with the agent itself in front of the terminal the move recorded for it", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "claude", argv: ["claude", "--resume", "sess-0001"], cwd: "/w" })])).toBe("running_on_herdr_core");
    // started through its interpreter, as agent.start counts a start
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "node", argv: ["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"], cwd: "/w" })])).toBe("running_on_herdr_core");
  });

  it("is ended only where a listing shows that terminal gone, finished, taken by another move's terminal, or with its shell back in front", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [])).toBe("herdr_core_copy_ended");
    expect(copyOnCore(MOVE, "t1", "claude", [{ ...live("t1", null), state: "exited" }])).toBe("herdr_core_copy_ended");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "claude", argv: ["claude"], cwd: "/w" }, { "ovis.move": "m2" })])).toBe("herdr_core_copy_ended");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", shellFront)])).toBe("herdr_core_copy_ended");
  });

  it("is unknown without a listing, without a recorded terminal, or with anything else in front", () => {
    expect(copyOnCore(MOVE, "t1", "claude", null)).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, undefined, "claude", [])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", null)])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "less", argv: ["less", "sess-0001"], cwd: "/w" })])).toBe("herdr_core_unknown");
  });

  it("takes no other terminal naming the conversation as evidence of the agent", () => {
    const viewer = live("t9", { pid: 30, name: "claude", argv: ["claude", "--resume", "sess-0001"], cwd: "/w" }, {});
    expect(copyOnCore(MOVE, "t1", "claude", [viewer])).toBe("herdr_core_copy_ended");
    expect(copyOnCore(MOVE, "t1", "claude", [viewer, live("t1", { pid: 20, name: "vim", argv: ["vim"], cwd: "/w" })])).toBe("herdr_core_unknown");
  });
});

describe("runMove", () => {
  it("records each agent's destination terminal before it launches there", async () => {
    const dir = mkdtempSync("/tmp/ovis-move-record-");
    try {
      const seen: (MoveJournal["moved"] | undefined)[] = [];
      const plan = { ready: true, revision: "r", workspaces: [{ workspace_id: "w", name: "w", tabs: [{ tab_id: "t", name: "1", root: { pane: "a" } }] }], panes: [{ pane_id: "a", cwd: "/a", name: null, verdict: { kind: "resume" as const, agent: "claude" as const, session_id: "sess-0001", argv: ["claude", "--resume", "sess-0001"], ended: true } }] };
      const destination: MoveDestination = {
        appArranged: async () => false, createWorkspace: async () => ({ workspaceId: "W", tabId: "T", paneId: "P7" }), createTab: async () => ({ tabId: "T", paneId: "P8" }),
        renameTab: async () => {}, split: async () => "P9", setRatio: async () => {}, renamePane: async () => {},
        start: async () => { seen.push(readJournal(dir, 1)?.moved); }, confirmResumed: async () => true, endMove: async () => {},
      };
      const source = { pane: async () => null, holdsPending: () => false, inputEmpty: async () => true, sendExit: async () => "sent" as const, runsConversation: async () => false, start: async () => {} };
      expect((await runMove(dir, 1, MOVE, plan, source, destination, { switchRuntime: () => null, source: "/run/herdr/runtime-move.sock" })).state).toBe("committed");
      expect(seen).toEqual([[{ pane_id: "a", agent: "claude", terminal: "P7" }]]);
      expect(readJournal(dir, 1)?.source).toBe("/run/herdr/runtime-move.sock");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });

const pane = (pane_id: string, session?: PaneInfo["agent_session"]): PaneInfo => ({ pane_id, tab_id: "t1", workspace_id: "w1", terminal_id: pane_id, focused: false, revision: 0, agent: null, agent_status: "unknown", ...(session ? { agent_session: session } : {}) });

/**
 * A move interrupted by another Ovis taking the core, with its journal as this version writes it: claude in `a` still runs
 * on the core, codex in `b` has its shell back there, claude in `c` has its terminal gone but a herdr pane still names its
 * conversation, and pi in `d` has no recorded terminal (as an older Ovis wrote it).
 */
async function interrupted({ reason = "core_taken", listening = true }: { reason?: string; listening?: boolean } = {}) {
  const root = mkdtempSync("/tmp/ovis-move-reopen-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const core = new FakeHcCore();
  const socket = join(root, "hc.sock");
  if (listening) {
    const served = await core.listen(socket);
    undo.push(() => served.close());
  }
  const labels = { "ovis.move": MOVE };
  const a = core.spawn({ argv: ["/bin/bash"], keep: true, labels });
  core.setForeground(a.address, { pid: 501, name: "claude", argv: ["claude", "--resume", "sess-aaaa01"], cwd: "/w" });
  const b = core.spawn({ argv: ["/bin/bash"], keep: true, labels });
  core.setForeground(b.address, { pid: b.pid!, name: "bash", argv: ["/bin/bash"], cwd: "/w" });
  const c = core.spawn({ argv: ["/bin/bash"], keep: true, labels });
  core.remove(c.address);
  const state = join(root, "state");
  const own = moveLockPath(join(root, "herdr", "herdr.sock"));
  const journal: MoveJournal = {
    id: MOVE, state: "interrupted", reason, core: socket, source: own,
    ended: [
      { pane_id: "a", agent: "claude", argv: ["claude", "--resume", "sess-aaaa01"], session: "sess-aaaa01" },
      { pane_id: "b", agent: "codex", argv: ["codex"], session: null },
      { pane_id: "c", agent: "claude", argv: ["claude", "--resume", "sess-cccc01"], session: "sess-cccc01" },
    ],
    moved: [
      { pane_id: "a", agent: "claude", terminal: a.address }, { pane_id: "b", agent: "codex", terminal: b.address },
      { pane_id: "c", agent: "claude", terminal: c.address }, { pane_id: "d", agent: "pi" },
    ],
    left: [],
  };
  mkdirSync(state, { recursive: true });
  writeFileSync(journalPath(state, 0), JSON.stringify(journal));
  // herdr: every listed pane a shell again; another pane still names c's conversation
  const herdrPanes = [pane("a"), pane("b"), pane("c"), pane("d"), pane("x", { agent: "claude", kind: "id", source: "herdr", value: "sess-cccc01" })];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "w" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [], panes: herdrPanes } as unknown as SessionSnapshot;
  const started: string[] = [];
  const serve = (lock: string, onStart?: (paneId: string) => void | Promise<void>): MoveService => {
    const source: MoveSource = {
      pane: async (id) => herdrPanes.some((entry) => entry.pane_id === id) ? { agent: null, status: "unknown", session: null, shellInFront: true } : null,
      holdsPending: () => false, inputEmpty: async () => null, sendExit: async () => "agent_busy", runsConversation: async () => false,
      start: async (id, argv) => { await onStart?.(id); started.push(`${id} ${argv.join(" ")}`); },
    };
    const service = moveService({
      stateDir: state, port: 0, serving: () => "herdr", facts: () => facts, stores: {}, holdsPending: () => false,
      lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
      switchRuntime: () => null, accepted: () => true, switching: () => false, lock: { path: lock },
      stopDeps: { snapshot: async () => snapshot, processInfo: async () => ({ shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo, sendKeys: async () => {}, signalGroup: () => {}, ownGroup: async () => null, terminalGroup: async () => null },
      previousCore: { open: async () => null },
      source,
    });
    undo.push(() => { service.stop(); });
    return service;
  };
  return { serve, own, root, state, started, snapshot };
}

type Interrupted = Extract<MoveStatus, { state: "interrupted" }>;
const statusOf = async (service: MoveService): Promise<Interrupted> => (await service.read()).status as Interrupted;
const byPane = (status: Interrupted) => Object.fromEntries(status.left.map((row) => [row.pane_id, row.why]));

describe("an interrupted move's agents", () => {
  it("are each running, ended or unknown as the reserved core lists their recorded terminal, and only an ended one the launch would take is offered", async () => {
    const { serve, own } = await interrupted();
    const status = await statusOf(serve(own));
    expect(byPane(status)).toEqual({ a: "running_on_herdr_core", b: "herdr_core_copy_ended", c: "herdr_core_copy_ended", d: "herdr_core_unknown" });
    expect(status.reopen).toEqual({ move: MOVE, panes: ["b"] });
  });

  it("are classified the same whatever stopped the move", async () => {
    const { serve, own } = await interrupted({ reason: "server_stopped" });
    expect(byPane(await statusOf(serve(own)))).toEqual({ a: "running_on_herdr_core", b: "herdr_core_copy_ended", c: "herdr_core_copy_ended", d: "herdr_core_unknown" });
  });

  it("are all unknown, and none offered, when the core cannot be listed", async () => {
    const { serve, own } = await interrupted({ listening: false });
    const status = await statusOf(serve(own));
    expect(new Set(Object.values(byPane(status)))).toEqual(new Set(["herdr_core_unknown"]));
    expect(status.reopen).toBeUndefined();
  });

  it("offers none the session guard of agentLaunch would refuse", async () => {
    const { serve, own, snapshot } = await interrupted();
    expect((await statusOf(serve(own))).reopen?.panes).not.toContain("c");
    // the very check a launch of c's conversation makes, on the same herdr panes
    expect(await beginPersonResume("claude", "sess-cccc01", async () => snapshot)).toMatchObject({ agent_started: false, error: { code: "session_in_use" } });
  });

  it("offers nothing to a server of another herdr session that shares the state folder, and refuses its click", async () => {
    const { serve, root, started } = await interrupted();
    const other = serve(moveLockPath(join(root, "other-herdr", "herdr.sock")));
    expect((await statusOf(other)).reopen).toBeUndefined();
    expect(await other.reopen(MOVE, ["b"])).toBe("not_owner");
    expect(started).toEqual([]);
  });
});

describe("reopening an interrupted move's agents", () => {
  it("starts only the shown entries that are still offered, writes the claim before the start, and never starts one twice", async () => {
    const { serve, own, state, started } = await interrupted();
    const claims: (string | undefined)[] = [];
    const service = serve(own, (id) => { claims.push(readJournal(state, 0)?.ended.find((entry) => entry.pane_id === id)?.reopen); });
    await statusOf(service);
    // a running one and an unknown one sent along are not added
    expect(await service.reopen(MOVE, ["a", "b", "d"])).toEqual({ reopened: 1, failed: 0 });
    expect(started).toEqual(["b codex"]);
    expect(claims).toEqual(["claimed"]);
    expect(readJournal(state, 0)?.ended.find((entry) => entry.pane_id === "b")?.reopen).toBe("started");
    const after = await statusOf(service);
    expect(byPane(after)["b"]).toBe("reopened");
    expect(after.reopen).toBeUndefined();
    expect(await service.reopen(MOVE, ["b"])).toBe("changed");
    expect(started).toEqual(["b codex"]);
  });

  it("refuses a click for another move than the one shown, and one naming none still offered, writing nothing", async () => {
    const { serve, own, state, started } = await interrupted();
    const service = serve(own);
    await statusOf(service);
    const before = readJournal(state, 0);
    expect(await service.reopen("m0", ["b"])).toBe("changed");
    expect(await service.reopen(MOVE, ["a", "c"])).toBe("changed");
    expect(await service.reopen(MOVE, [])).toBe("changed");
    expect(started).toEqual([]);
    expect(readJournal(state, 0)).toEqual(before);
  });

  it("starts an agent once when two servers of the same herdr session are clicked at the same time", async () => {
    const { serve, own, started } = await interrupted();
    const first = serve(own);
    const second = serve(own);
    await Promise.all([statusOf(first), statusOf(second)]);
    const answers = await Promise.all([first.reopen(MOVE, ["b"]), second.reopen(MOVE, ["b"])]);
    expect(started).toEqual(["b codex"]);
    expect(answers.filter((answer) => typeof answer === "object" && "reopened" in answer)).toEqual([{ reopened: 1, failed: 0 }]);
  });
});
