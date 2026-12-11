import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { coreEndpoint, takeCoreLock } from "../../herdr-core/core-lock.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";
import { moveLockPath } from "./runtime-move-lock.ts";
import type { MoveDestination } from "./runtime-move-run.ts";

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

/** a herdr session of one plain shell, ready to move; the core's socket this server would move to, and what the move did there */
function setup() {
  const root = mkdtempSync("/tmp/ovis-move-core-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const socket = join(root, "hc.sock");
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [],
    panes: [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: null, agent_status: "unknown" }] } as unknown as SessionSnapshot;
  const did: string[] = [];
  const record = (what: string) => async () => { did.push(what); };
  const destination: MoveDestination & { close: () => void } = {
    appArranged: async () => false,
    createWorkspace: async () => { did.push("createWorkspace"); return { workspaceId: "cw", tabId: "ct", paneId: "cp" }; },
    createTab: async () => { did.push("createTab"); return { tabId: "ct", paneId: "cp" }; },
    renameTab: record("renameTab"), split: async () => { did.push("split"); return "cp2"; }, setRatio: record("setRatio"), renamePane: record("renamePane"),
    start: record("start"), confirmResumed: async () => { did.push("confirmResumed"); return true; }, endMove: record("endMove"), close: () => {},
  };
  // the look for an earlier move's terminals: the first one after the test arms it waits for the test, the rest answer at once
  let armed: { asked: PromiseWithResolvers<void>; held: PromiseWithResolvers<void> } | null = null;
  const armLook = () => {
    armed = { asked: Promise.withResolvers<void>(), held: Promise.withResolvers<void>() };
    return armed;
  };
  const state = join(root, "state");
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
  });
  undo.push(() => { service.cancel(); service.stop(); });
  /** another Ovis takes the core this server would move to */
  const served = () => {
    const release = takeCoreLock(coreEndpoint(socket));
    if (release === null) throw new Error("the core's lock was taken already");
    undo.push(release);
  };
  const revision = async () => ((await service.read()) as Extract<MovePlanResponse, { available: true }>).plan.revision;
  return { service, did, served, revision, armLook, state };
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
  expect(await starting).toBeNull();
  let status = (await service.read()).status;
  for (let reads = 0; reads < 50 && (status.state === "moving" || status.state === "waiting" || status.state === "idle"); reads++) status = (await service.read()).status;
  expect(status).toMatchObject({ state: "rolled_back", reason: expect.stringContaining("Another Ovis already serves this herdr-core") });
  expect(did).toEqual([]);
  expect((existsSync(state) ? readdirSync(state) : []).filter((name) => name.startsWith("runtime-move-"))).toEqual([]);
});
