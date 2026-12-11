import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MovedTerminal } from "./runtime-move-previous.ts";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { coreEndpoint, takeCoreLock } from "../../herdr-core/core-lock.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";
import { moveLockPath, takeMoveLock } from "./runtime-move-lock.ts";
import type { MoveDestination } from "./runtime-move-run.ts";

/**
 * The desktop app's import of herdr's work: the plan of herdr's own session, built on the core the app's server serves
 * (and holds), with no runtime switch at the end. On that core an earlier import's terminals are the person's work.
 */
const facts: HerdrRuntimeFacts = { serving: "herdr-core", source: "env", tui: { installed: true, running: true }, app_installed: false, switch_to: null, locked: "desktop" };
const saved = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"] };
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

const shell = (id: string, cwd: string) => ({ pane_id: id, tab_id: "t1", workspace_id: "w1", cwd, agent: null, agent_status: "unknown" });

/**
 * herdr's session (a shell, and an idle Claude Code when `agent`), the app's core, and what the import did. `earlier`:
 * terminals an earlier import labeled on that core; `herdr`: whether herdr's socket is on the PC.
 */
function setup({ agent = false, earlier = [], herdr = true }: { agent?: boolean; earlier?: MovedTerminal[]; herdr?: boolean } = {}) {
  const root = mkdtempSync("/tmp/ovis-move-import-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const core = join(root, "hc.sock");
  process.env["HC_SOCKET"] = core;
  delete process.env["OVIS_HC_ENV"];
  const herdrSocket = join(root, "herdr", "herdr.sock");
  mkdirSync(join(root, "herdr"));
  const panes = [shell("p1", root), ...agent ? [{ pane_id: "p2", tab_id: "t1", workspace_id: "w1", cwd: root, agent: "claude", agent_status: "idle" }] : []];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "web" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [], panes } as unknown as SessionSnapshot;
  const did: string[] = [];
  const record = (what: string) => async () => { did.push(what); };
  const closed = Promise.withResolvers<void>();
  /** the core each build was given */
  const built: string[] = [];
  const destination: MoveDestination & { close: () => void } = {
    appArranged: async () => false,
    createWorkspace: async () => { did.push("createWorkspace"); return { workspaceId: "cw", tabId: "ct", paneId: "cp" }; },
    createTab: async () => { did.push("createTab"); return { tabId: "ct", paneId: "cp" }; },
    renameTab: record("renameTab"), split: async () => { did.push("split"); return "cp2"; }, setRatio: record("setRatio"), renamePane: record("renamePane"),
    start: record("start"), confirmResumed: async () => true, endMove: async (move) => { did.push(`endMove ${move}`); }, close: () => closed.resolve(),
  };
  const state = join(root, "state");
  const service: MoveService = moveService({
    stateDir: state, port: 0, serving: () => "herdr-core", facts: () => facts, stores: {},
    // this server's own panes: an import never asks them about herdr's, whose input box it cannot read
    holdsPending: () => false, lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => true,
    switchRuntime: () => { did.push("switchRuntime"); return null; }, accepted: () => true, switching: () => false,
    // the lock a move of this server's own runtime would take: an import takes herdr's
    lock: { path: moveLockPath(join(root, "own.sock")) },
    importFrom: () => herdr ? herdrSocket : null,
    stopDeps: { snapshot: async () => snapshot, processInfo: async () => ({ shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo, sendKeys: async () => { did.push("sendKeys"); }, signalGroup: () => { did.push("signalGroup"); }, ownGroup: async () => null, terminalGroup: async () => null },
    previousCore: {
      open: async () => earlier.length === 0 ? null : { moved: async () => earlier, get: async () => null, kill: async (address) => { did.push(`kill ${address}`); }, close: () => {} },
    },
    destination: async (_state, _id, at) => { built.push(at); did.push("build"); return destination; },
  });
  undo.push(() => { service.cancel(); service.stop(); });
  const read = async () => await service.read();
  const revision = async () => ((await read()) as Extract<MovePlanResponse, { available: true }>).plan.revision;
  return { service, did, read, revision, closed, built, core, herdrSocket, state, root };
}

it("answers herdr's own plan as an import, builds it on the core this server serves and holds, and switches nothing", async () => {
  const { service, did, read, revision, closed, built, core } = setup();
  // this server serves that core, so it holds the core's lock (core-lock.ts) for its whole life
  const held = takeCoreLock(coreEndpoint(core));
  if (held === null) throw new Error("the core's lock was taken already");
  undo.push(held);
  const shown = await read();
  expect(shown).toMatchObject({ available: true, mode: "import", status: { state: "idle" } });
  expect(await service.start(await revision())).toBeNull();
  await closed.promise;
  expect(built).toEqual([coreEndpoint(core).path]);
  expect(did).toContain("createWorkspace");
  expect(did).not.toContain("switchRuntime");
  expect((await read()).status).toEqual({ state: "done" });
});

it("types nothing into herdr's agents: an idle one is the person's to close, and the import waits for it", async () => {
  const { service, did, read, revision, herdrSocket } = setup({ agent: true });
  const answer = await read() as Extract<MovePlanResponse, { available: true }>;
  expect(answer.plan.panes.find((pane) => pane.pane_id === "p2")?.verdict).toEqual({ kind: "needs_you", agent: "claude" });
  expect(answer.plan.ready).toBe(false);
  expect(await service.start(await revision())).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  // the wait holds the move's lock of herdr's own session: an Ovis serving that herdr cannot move it meanwhile
  expect(await takeMoveLock(moveLockPath(herdrSocket))).toBeNull();
  expect(did).toEqual([]);
});

it("never offers to end an earlier import's terminals, which are the person's work in the app, and builds no second copy beside them", async () => {
  const shell: MovedTerminal = { address: "t-1", argv: ["/bin/bash"], created_ms: 1, cwd: "/w", pid: 42, foreground: { pid: 42, name: "bash", argv: ["/bin/bash"], cwd: "/w" }, labels: { "ovis.move": "earlier" }, state: "live" } as MovedTerminal;
  const { service, did, read, revision, state } = setup({ earlier: [shell] });
  // the earlier import is this server's own: its journal names it
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "runtime-move-0.json"), JSON.stringify({ id: "earlier", state: "done", ended: [], left: [] }));
  const answer = await read();
  expect(answer).toMatchObject({ available: true, mode: "import" });
  expect("previous" in answer).toBe(false);
  expect(await service.prepareEndPrevious()).toBe("unavailable");
  expect(await service.start(await revision())).toBe("previous_move_running");
  expect(did).toEqual([]);
});

it("is not offered while herdr's socket is not on this PC", async () => {
  const { service, read } = setup({ herdr: false });
  expect(await read()).toEqual({ available: false, reason: "no_herdr_tui", mode: "import", status: { state: "idle" } });
  expect(await service.start("any")).toBe("unavailable");
});
