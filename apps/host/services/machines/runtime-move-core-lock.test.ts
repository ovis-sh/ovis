import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { coreEndpoint, takeCoreLock } from "../../herdr-core/core-lock.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { coreDestination, moveService, type MoveService, type MoveServiceOptions } from "./runtime-move-service.ts";
import { hcPreviousMoveCore } from "./runtime-move-previous.ts";
import { moveLockPath } from "./runtime-move-lock.ts";
import { journalPath, type MoveDestination, type MoveJournal } from "./runtime-move-run.ts";

/**
 * A move to herdr-core whose core another Ovis already serves: refused before this server's herdr is touched (no agent
 * ended, nothing built on the core, no switch asked), when the move is asked for and again under the move's lock.
 */
const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const saved = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"], OVIS_HC_BIN: process.env["OVIS_HC_BIN"] };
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
function setup({ duringBuild, journal, journalAt, taken, build }: { duringBuild?: () => void; journal?: MoveJournal; journalAt?: (socket: string) => MoveJournal; taken?: boolean; build?: MoveServiceOptions["destination"] } = {}) {
  const root = mkdtempSync("/tmp/ovis-move-core-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const socket = join(root, "hc.sock");
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [],
    panes: [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: null, agent_status: "unknown" }] } as unknown as SessionSnapshot;
  const did: string[] = [];
  const record = (what: string) => async () => { did.push(what); };
  /** the move let go of what it built with (go()'s end) */
  const closed = Promise.withResolvers<void>();
  /** the move asked to switch */
  const switched = Promise.withResolvers<void>();
  /** the socket each look for an earlier move's terminals was asked of (undefined: the one hc's settings name then) */
  const looked: (string | undefined)[] = [];
  const destination: MoveDestination & { close: () => void } = {
    appArranged: async () => false,
    createWorkspace: async () => { did.push("createWorkspace"); duringBuild?.(); return { workspaceId: "cw", tabId: "ct", paneId: "cp" }; },
    createTab: async () => { did.push("createTab"); return { tabId: "ct", paneId: "cp" }; },
    renameTab: record("renameTab"), split: async () => { did.push("split"); return "cp2"; }, setRatio: record("setRatio"), renamePane: record("renamePane"),
    start: record("start"), confirmResumed: async () => { did.push("confirmResumed"); return true; }, endMove: async (move) => { did.push(`endMove ${move}`); }, close: () => closed.resolve(),
  };
  // the look for an earlier move's terminals: once the test arms it, the look after `skip` more waits for the test, the
  // rest answer at once (a start looks once, then its go() again under the move's lock)
  let armed: { asked: PromiseWithResolvers<void>; held: PromiseWithResolvers<void>; skip: number } | null = null;
  const armLook = (skip = 0) => {
    armed = { asked: Promise.withResolvers<void>(), held: Promise.withResolvers<void>(), skip };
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
    switchRuntime: () => { did.push("switchRuntime"); switched.resolve(); return null; }, accepted: () => true, switching: () => false, lock: { path: moveLockPath(join(root, "herdr.sock")) },
    // the shell is in front of its pane: nothing runs there, so the move is ready at once
    stopDeps: { snapshot: async () => snapshot, processInfo: async () => ({ shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo, sendKeys: async () => { did.push("sendKeys"); }, signalGroup: () => { did.push("signalGroup"); }, ownGroup: async () => null, terminalGroup: async () => null },
    previousCore: {
      open: async (at) => {
        looked.push(at);
        const look = armed;
        if (look === null) return null;
        if (look.skip > 0) { look.skip--; return null; }
        armed = null;
        look.asked.resolve();
        await look.held.promise;
        return null;
      },
    },
    destination: build ?? (async () => { did.push("build"); return destination; }),
  });
  undo.push(() => { service.cancel(); service.stop(); });
  /** another Ovis takes the core this server would move to */
  const served = () => {
    const release = takeCoreLock(coreEndpoint(socket));
    if (release === null) throw new Error("the core's lock was taken already");
    undo.push(release);
  };
  const revision = async () => ((await service.read()) as Extract<MovePlanResponse, { available: true }>).plan.revision;
  return { service, did, served, revision, armLook, state, socket, closed, switched, root, looked };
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

/**
 * A move that ended three agents here and started each in a terminal of its own on the core at `socket`, then asked to
 * switch: that server never came up there.
 */
const stranded = (socket: string, terminals: readonly string[]): MoveJournal => ({
  id: "m1", state: "switching", core: socket, left: [],
  ended: [
    { pane_id: "p1", agent: "claude", argv: ["claude", "--resume", "s1"], session: "s1", terminal: terminals[0]! },
    { pane_id: "p2", agent: "codex", argv: ["codex", "resume", "s2"], session: "s2", terminal: terminals[1]! },
    { pane_id: "p3", agent: "claude", argv: ["claude", "--resume", "s3"], session: "s3", terminal: terminals[2]! },
  ],
});

it("shows each agent of an interrupted move as running, ended or unknown by what the core's listing shows of its own terminal, and guesses nothing", async () => {
  const core = new FakeHcCore();
  const shell = ["/bin/bash"];
  // p1: its terminal runs its conversation in front. p3: its terminal is there, but the core cannot tell what runs in front
  const one = core.spawn({ argv: shell, keep: true });
  core.setForeground(one.address, { argv: ["claude", "--resume", "s1"], cwd: "/", name: "claude", pid: (one.pid ?? 0) + 1 });
  const three = core.spawn({ argv: shell, keep: true });
  core.setForeground(three.address, null);
  // p2: its terminal is gone from the core
  const { service, socket, did } = setup({ journalAt: (path) => stranded(path, [one.address, "t-gone", three.address]), taken: true });
  rmSync(socket, { force: true });
  const listening = await core.listen(socket);
  undo.push(() => { void listening.close(); });
  const { status } = await service.read();
  expect(status).toMatchObject({ state: "interrupted", reason: "core_taken",
    left: [{ pane_id: "p1", why: "running_on_herdr_core" }, { pane_id: "p2", why: "herdr_core_copy_ended" }, { pane_id: "p3", why: "herdr_core_unknown" }] });
  expect(status).not.toHaveProperty("reopen");
  expect(did).toEqual([]);
});

it("says it cannot tell for every agent when the core the move went to cannot be listed", async () => {
  const root = mkdtempSync("/tmp/ovis-move-core-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const { service } = setup({ journal: stranded(join(root, "hc.sock"), ["t1", "t2", "t3"]) });
  expect((await service.read()).status).toMatchObject({ state: "interrupted",
    left: [{ pane_id: "p1", why: "herdr_core_unknown" }, { pane_id: "p2", why: "herdr_core_unknown" }, { pane_id: "p3", why: "herdr_core_unknown" }] });
});

it("builds on the core it reserved, through hc connect's own line, when hc's settings name another core by then", async () => {
  // the real build, its failure (if any) said instead of waited out
  const failed = Promise.withResolvers<string>();
  const { service, revision, armLook, socket, root } = setup({ build: async (stateDir, id, core) => {
    try { return await coreDestination(stateDir, id, core); } catch (error) { failed.resolve(String(error)); throw error; }
  } });
  // an hc whose `connect` is a line to the socket HC_SOCKET names, as hc's own does
  const bridge = join(root, "bridge.ts");
  writeFileSync(bridge, "const socket = await Bun.connect({ unix: process.env.HC_SOCKET!, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n");
  const bin = join(root, "hc");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${bridge}'\n`, { mode: 0o755 });
  process.env["OVIS_HC_BIN"] = bin;
  const reserved = new FakeHcCore();
  const other = new FakeHcCore();
  const otherSocket = join(root, "other.sock");
  for (const [core, path] of [[reserved, socket], [other, otherSocket]] as const) {
    const listening = await core.listen(path);
    undo.push(() => { void listening.close(); });
  }
  // the first call either core hears comes on the build's own line (its look at the layout, before it builds)
  const reached = Promise.withResolvers<string>();
  reserved.heard = () => reached.resolve("reserved");
  other.heard = () => reached.resolve("other");
  const shown = await revision();
  // the start's own look passes; go()'s, after it reserved the core, waits
  const look = armLook(1);
  expect(await service.start(shown)).toBeNull();
  // the move holds its core: now the settings name another one, before the move opens its line
  await look.asked.promise;
  process.env["HC_SOCKET"] = otherSocket;
  look.held.resolve();
  expect(await Promise.race([reached.promise, failed.promise.then((reason) => `build failed: ${reason}`)])).toBe("reserved");
  expect(other.log.filter((entry) => entry.what === "call")).toEqual([]);
}, 60_000);

/** an hc in `dir` that answers `--version` as 0.1.23: what discovery runs before a look for an earlier move */
function standInHc(dir: string): void {
  const bin = join(dir, "hc");
  writeFileSync(bin, "#!/bin/sh\necho 'hc 0.1.23'\n", { mode: 0o755 });
  process.env["OVIS_HC_BIN"] = bin;
}

it("looks for an earlier move's terminals on the core it is given, whatever core hc's settings name", async () => {
  const root = mkdtempSync("/tmp/ovis-move-look-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  standInHc(root);
  delete process.env["OVIS_HC_ENV"];
  const given = new FakeHcCore();
  given.spawn({ argv: ["/bin/bash"], keep: true, labels: { "ovis.move": "earlier" } });
  const named = new FakeHcCore();
  const givenSocket = join(root, "given.sock");
  const namedSocket = join(root, "named.sock");
  for (const [core, path] of [[given, givenSocket], [named, namedSocket]] as const) {
    const listening = await core.listen(path);
    undo.push(() => { void listening.close(); });
  }
  process.env["HC_SOCKET"] = namedSocket;
  const line = await hcPreviousMoveCore().open(givenSocket);
  if (line === null) throw new Error("no line to the given core");
  try { expect((await line.moved()).map((terminal) => terminal.labels["ovis.move"])).toEqual(["earlier"]); }
  finally { line.close(); }
});

it("makes its last look for an earlier move's terminals on the core it reserved", async () => {
  const { service, revision, armLook, socket, looked } = setup();
  const shown = await revision();
  // the start's own look passes; go()'s, after it reserved the core, waits
  const look = armLook(1);
  expect(await service.start(shown)).toBeNull();
  await look.asked.promise;
  expect(looked.at(-1)).toBe(coreEndpoint(socket).path);
  look.held.resolve();
});
