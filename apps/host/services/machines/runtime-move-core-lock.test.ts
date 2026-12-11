import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { coreEndpoint, takeCoreLock } from "../../herdr-core/core-lock.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";
import { moveLockPath } from "./runtime-move-lock.ts";
import { journalPath, type MoveDestination, type MoveJournal, type MoveSource } from "./runtime-move-run.ts";

/**
 * A move to herdr-core whose core another Ovis already serves: refused before this server's herdr is touched (no agent
 * ended, nothing built on the core, no switch asked), when the move is asked for and again under the move's lock.
 */
const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const saved = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"] };
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

/**
 * A herdr session of one plain shell, ready to move; the core's socket this server would move to, and what the move did
 * there. `duringBuild` runs as the move builds on the core; `journal` is a move this server's state folder holds as it
 * starts (one whose switch never came up); `source` stands in for this server's herdr.
 */
function setup({ duringBuild, journal, journalAt, source, taken }: { duringBuild?: () => void; journal?: MoveJournal; journalAt?: (socket: string) => MoveJournal; source?: MoveSource; taken?: boolean } = {}) {
  const root = mkdtempSync("/tmp/ovis-move-core-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const socket = join(root, "hc.sock");
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [],
    panes: [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: null, agent_status: "unknown" }] } as unknown as SessionSnapshot;
  const did: string[] = [];
  const record = (what: string) => async () => { did.push(what); };
  /** the move let go of what it built with (go()'s end, or a restore's) */
  const closed = Promise.withResolvers<void>();
  const destination: MoveDestination & { close: () => void } = {
    appArranged: async () => false,
    createWorkspace: async () => { did.push("createWorkspace"); duringBuild?.(); return { workspaceId: "cw", tabId: "ct", paneId: "cp" }; },
    createTab: async () => { did.push("createTab"); return { tabId: "ct", paneId: "cp" }; },
    renameTab: record("renameTab"), split: async () => { did.push("split"); return "cp2"; }, setRatio: record("setRatio"), renamePane: record("renamePane"),
    start: record("start"), confirmResumed: async () => { did.push("confirmResumed"); return true; }, endMove: async (move) => { did.push(`endMove ${move}`); }, close: () => closed.resolve(),
  };
  // the look for an earlier move's terminals: the first one after the test arms it waits for the test, the rest answer at once
  let armed: { asked: PromiseWithResolvers<void>; held: PromiseWithResolvers<void> } | null = null;
  const armLook = () => {
    armed = { asked: Promise.withResolvers<void>(), held: Promise.withResolvers<void>() };
    return armed;
  };
  const state = join(root, "state");
  // another Ovis serves the core already as this server comes up
  if (taken) {
    const release = takeCoreLock(coreEndpoint(socket));
    if (release === null) throw new Error("the core's lock was taken already");
    undo.push(release);
  }
  const written = journal ?? journalAt?.(socket);
  if (written) {
    mkdirSync(state, { recursive: true, mode: 0o700 });
    writeFileSync(journalPath(state, 0), JSON.stringify(written));
  }
  const service: MoveService = moveService({
    stateDir: state, port: 0, serving: () => "herdr", facts: () => facts, stores: {}, holdsPending: () => false,
    lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
    switchRuntime: () => { did.push("switchRuntime"); return null; }, accepted: () => true, switching: () => false, lock: { path: moveLockPath(join(root, "herdr.sock")) },
    // the shell is in front of its pane: nothing runs there, so the move is ready at once
    stopDeps: { snapshot: async () => snapshot, processInfo: async () => ({ shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo, sendKeys: async () => { did.push("sendKeys"); }, signalGroup: () => { did.push("signalGroup"); }, ownGroup: async () => null, terminalGroup: async () => null },
    previousCore: {
      open: async () => {
        const look = armed;
        armed = null;
        if (look !== null) { look.asked.resolve(); await look.held.promise; }
        return null;
      },
    },
    destination: async () => { did.push("build"); return destination; },
    ...(source ? { source } : {}),
  });
  undo.push(() => { service.cancel(); service.stop(); });
  /** another Ovis takes the core this server would move to */
  const served = () => {
    const release = takeCoreLock(coreEndpoint(socket));
    if (release === null) throw new Error("the core's lock was taken already");
    undo.push(release);
  };
  const revision = async () => ((await service.read()) as Extract<MovePlanResponse, { available: true }>).plan.revision;
  return { service, did, served, revision, armLook, state, socket, closed };
}

it("refuses a move whose core another Ovis serves when it is asked for, and touches neither side", async () => {
  const { service, did, served, revision, state } = setup();
  served();
  expect(await service.start(await revision())).toBe("core_served");
  expect(did).toEqual([]);
  expect((await service.read()).status.state).toBe("idle");
  expect(existsSync(state) ? readdirSync(state) : []).toEqual([]);
});

it("refuses it again under the move's lock when another Ovis took the core since it was asked for, before anything is ended or built", async () => {
  const { service, did, served, revision, armLook, state } = setup();
  const shown = await revision();
  const look = armLook();
  const starting = service.start(shown);
  // the move is past its first look at the core, and waits on its look for an earlier move's terminals
  await look.asked.promise;
  served();
  look.held.resolve();
  // the start hands the ready move to go(), which looks again before its first wait: by the start's answer it has refused
  expect(await starting).toBeNull();
  expect((await service.read()).status).toMatchObject({ state: "rolled_back", reason: expect.stringContaining("Another Ovis already serves this herdr-core") });
  expect(did).toEqual([]);
  expect((existsSync(state) ? readdirSync(state) : []).filter((name) => name.startsWith("runtime-move-"))).toEqual([]);
});

it("keeps the core reserved from go() through the switch: another server that tries to take it meanwhile is refused, and the move goes through", async () => {
  const attempts: string[] = [];
  let socketOf = "";
  const { service, did, revision, closed, socket } = setup({
    duringBuild: () => {
      const release = takeCoreLock(coreEndpoint(socketOf));
      attempts.push(release === null ? "refused" : "taken");
      release?.();
    },
  });
  socketOf = socket;
  expect(await service.start(await revision())).toBeNull();
  await closed.promise;
  expect(attempts).toEqual(["refused"]);
  expect(did).toContain("switchRuntime");
  expect((await service.read()).status.state).toBe("done");
  // asked to switch, it holds the core until this process ends, when the server the switch starts takes it
  expect(takeCoreLock(coreEndpoint(socket))).toBeNull();
});

/** this server's herdr as the move found it: every pane a plain shell in front, and `open` the conversations it runs */
function herdrPanes(open: readonly string[] = []) {
  const started: string[] = [];
  const source: MoveSource = {
    pane: async () => ({ agent: null, status: "unknown", session: null, shellInFront: true }),
    holdsPending: () => false,
    inputEmpty: async () => true,
    sendExit: async () => "sent",
    runsConversation: async (_agent, session) => open.includes(session),
    start: async (paneId, argv) => { started.push(`${paneId} ${argv.join(" ")}`); },
  };
  return { source, started };
}

/** a move that ended agents in herdr and asked to switch to the core at `socket`, whose server never came up there */
const stranded = (socket: string): MoveJournal => ({
  id: "m1", state: "switching", core: socket, left: [],
  ended: [
    { pane_id: "p1", agent: "claude", argv: ["claude", "--resume", "s1"], session: "s1" },
    { pane_id: "p2", agent: "codex", argv: ["codex", "resume", "s2"], session: "s2" },
    { pane_id: "p3", agent: "claude", argv: ["claude", "--resume", "s3"], session: "s3" },
  ],
});

it("leaves a move whose switch never came up interrupted, its agents listed as they are, and starts nothing on its own", async () => {
  const { source, started } = herdrPanes();
  const root = mkdtempSync("/tmp/ovis-move-core-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const { service, did } = setup({ journal: stranded(join(root, "hc.sock")), source });
  // no core runs where the move went: no copy of theirs runs there, so each may be reopened, on request only
  const { status } = await service.read();
  expect(status).toMatchObject({ state: "interrupted", reopen: true, left: [{ pane_id: "p1", why: "reopenable" }, { pane_id: "p2", why: "reopenable" }, { pane_id: "p3", why: "reopenable" }] });
  expect({ did, started }).toEqual({ did: [], started: [] });
});

it("says another Ovis took the core, and reopens in herdr, once and on request, exactly the listed agents whose conversation runs nowhere", async () => {
  const { source, started } = herdrPanes(["s3"]);
  // the core the move went to: another Ovis serves it now, and s2's conversation still runs there
  const { service, socket, did } = setup({ journalAt: (path) => stranded(path), source, taken: true });
  const core = new FakeHcCore();
  core.spawn({ argv: ["codex", "resume", "s2"], keep: true });
  rmSync(socket, { force: true });
  const listening = await core.listen(socket);
  undo.push(() => { void listening.close(); });
  // each listed as it is: s1 runs nowhere, s2 on the core, s3 in another herdr pane
  expect((await service.read()).status).toMatchObject({ state: "interrupted", reason: "core_taken", reopen: true,
    left: [{ pane_id: "p1", why: "reopenable" }, { pane_id: "p2", why: "running_on_herdr_core" }, { pane_id: "p3", why: "conversation_open_elsewhere" }] });
  expect(await service.reopen()).toBeNull();
  // s1 runs nowhere: reopened in its herdr pane. s2 runs on the core, s3 in another herdr pane: neither is
  expect(started).toEqual(["p1 claude --resume s1"]);
  const after = (await service.read()).status;
  expect(after).toMatchObject({ state: "interrupted", reason: "reopened", left: [{ pane_id: "p2", why: "running_on_herdr_core" }, { pane_id: "p3", why: "conversation_open_elsewhere" }] });
  expect(after.state === "interrupted" && after.reopen).toBeFalsy();
  // asked again, it reopens nothing more
  expect(await service.reopen()).toBe("no_offer");
  expect(started).toEqual(["p1 claude --resume s1"]);
  expect(did).toEqual([]);
});

it("offers no reopen while every listed agent still runs on the core another Ovis took, and reopens nothing when asked", async () => {
  const { source, started } = herdrPanes();
  const both = (path: string): MoveJournal => ({ ...stranded(path), ended: stranded(path).ended.slice(0, 2) });
  const { service, socket, did } = setup({ journalAt: both, source, taken: true });
  const core = new FakeHcCore();
  core.spawn({ argv: ["claude", "--resume", "s1"], keep: true });
  core.spawn({ argv: ["codex", "resume", "s2"], keep: true });
  rmSync(socket, { force: true });
  const listening = await core.listen(socket);
  undo.push(() => { void listening.close(); });
  const { status } = await service.read();
  expect(status).toMatchObject({ state: "interrupted", reason: "core_taken", left: [{ pane_id: "p1", why: "running_on_herdr_core" }, { pane_id: "p2", why: "running_on_herdr_core" }] });
  expect(status.state === "interrupted" && status.reopen).toBeFalsy();
  expect(await service.reopen()).toBe("no_offer");
  expect({ did, started }).toEqual({ did: [], started: [] });
});
