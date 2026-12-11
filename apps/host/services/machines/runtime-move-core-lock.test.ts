import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { coreEndpoint, takeCoreLock } from "../../herdr-core/core-lock.ts";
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
function setup({ duringBuild, journal, source }: { duringBuild?: () => void; journal?: MoveJournal; source?: MoveSource } = {}) {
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
  if (journal) {
    mkdirSync(state, { recursive: true, mode: 0o700 });
    writeFileSync(journalPath(state, 0), JSON.stringify(journal));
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

it("puts the agents back in herdr when the server the switch started never came up on the core", async () => {
  const started: string[] = [];
  const source: MoveSource = {
    pane: async () => ({ agent: null, status: "unknown", session: null, shellInFront: true }),
    holdsPending: () => false,
    inputEmpty: async () => true,
    sendExit: async () => "sent",
    runsConversation: async () => false,
    start: async (paneId, argv) => { started.push(`${paneId} ${argv.join(" ")}`); },
  };
  const journal: MoveJournal = { id: "m1", state: "switching", ended: [{ pane_id: "p1", agent: "claude", argv: ["claude", "--resume", "s1"], session: "s1" }], left: [] };
  const { service, did, closed, state } = setup({ journal, source });
  // not left interrupted: this herdr server puts the move back as it comes up
  expect((await service.read()).status.state).not.toBe("interrupted");
  await closed.promise;
  expect(did).toContain("endMove m1");
  expect(started).toEqual(["p1 claude --resume s1"]);
  expect((await service.read()).status).toMatchObject({ state: "rolled_back", left: [] });
  expect((JSON.parse(readFileSync(journalPath(state, 0), "utf8")) as MoveJournal).state).toBe("rolled_back");
});
