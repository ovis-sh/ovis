import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MoveEndPreviousOffer, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import type { MovedTerminal, PreviousMoveCore } from "./runtime-move-previous.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";

// After a move and a switch back to herdr, the terminals that move built still run on herdr-core:
// a second move would build a second copy beside them.
const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const roots: string[] = [];
const services: MoveService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) { service.cancel(); service.stop(); }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Front = { pid: number; name: string; argv: string[] } | null;
/** a moved terminal: its shell (pid 100, a login bash) with `front` in front; by default that shell itself */
const terminal = (address: string, move: string | null, front: Front = { pid: 100, name: "bash", argv: ["-bash"] }): MovedTerminal => ({
  address, argv: ["/bin/bash", "-l"], created_ms: 1, cwd: `/w/${address}`, pid: 100, state: "live",
  labels: move === null ? {} : { "ovis.move": move },
  foreground: front === null ? null : { ...front, cwd: `/w/${address}` },
});

/** one herdr-core shared by every service of a test; `look` runs once each list is taken, `before` before each read of one terminal */
function fakeCore() {
  const terminals: MovedTerminal[] = [];
  const killed: string[] = [];
  const state = { unreachable: false, none: false, opened: 0, closed: 0 };
  const hooks: { look: (() => void | Promise<void>) | null; before: ((address: string) => void) | null; closed: (() => void) | null } = { look: null, before: null, closed: null };
  const core: PreviousMoveCore = {
    open: async () => {
      state.opened++;
      if (state.unreachable) throw new Error("herdr-core did not answer");
      if (state.none) return null;
      return {
        moved: async () => {
          const listed = terminals.filter((entry) => entry.state === "live" && entry.labels["ovis.move"]).map((entry) => structuredClone(entry));
          await hooks.look?.();
          return listed;
        },
        get: async (address) => { hooks.before?.(address); const found = terminals.find((entry) => entry.address === address); return found ? structuredClone(found) : null; },
        kill: async (address) => { killed.push(address); const found = terminals.find((entry) => entry.address === address); if (found) found.state = "finished"; },
        close: () => { state.closed++; hooks.closed?.(); },
      };
    },
  };
  return { core, terminals, killed, state, hooks };
}

/** a server of its own (state folder, journal of its moves `own`) on the shared core; `busy` holds a move at waiting */
function world(shared: ReturnType<typeof fakeCore>, own: string[] = ["m1"], options: { busy?: boolean; lock?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ovis-runtime-move-previous-"));
  roots.push(root);
  const stateDir = join(root, "state");
  mkdirSync(stateDir);
  // moves this server ran: set aside once the runtime went back to herdr
  for (const id of own) writeFileSync(join(stateDir, `runtime-move-0.${id}.json`), JSON.stringify({ id, state: "done", ended: [], left: [] }));
  const pane = { pane_id: "p1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: options.busy ? "codex" : null, agent_status: options.busy ? "working" : undefined };
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [], panes: [pane] } as unknown as SessionSnapshot;
  const built: string[] = [];
  const service = moveService({
    stateDir, port: 0, serving: () => "herdr", facts: () => facts, stores: {}, holdsPending: () => false,
    lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
    switchRuntime: () => null, accepted: () => true, switching: () => false, lock: { path: options.lock ?? join(root, "runtime-move.sock") },
    previousCore: shared.core,
    destination: async (_state, id) => { built.push(id); throw new Error("this test builds nothing"); },
    stopDeps: {
      snapshot: async () => snapshot,
      processInfo: async (paneId): Promise<PaneProcessInfo> => ({ pane_id: paneId, shell_pid: 7, foreground_process_group_id: 7, foreground_processes: [] }),
      sendKeys: async () => {}, signalGroup: () => {}, ownGroup: async () => 999, terminalGroup: async () => null,
    },
  });
  services.push(service);
  const read = async () => (await service.read()) as Extract<MovePlanResponse, { available: true }>;
  const offer = async () => (await service.prepareEndPrevious()) as MoveEndPreviousOffer;
  return { service, read, offer, built, pane, root };
}

it("reports what earlier moves left on herdr-core, and starts no move beside it", async () => {
  const shared = fakeCore();
  shared.terminals.push(
    terminal("idle", "m1"),
    terminal("sleeping", "m1", { pid: 201, name: "sleep", argv: ["sleep", "900"] }),
    terminal("unread", "m1", null),
    terminal("elsewhere", "m9"),
    terminal("mine", null),
  );
  const { service, read } = world(shared);
  const answer = await read();
  expect(answer.previous).toEqual({ checked: true, shells: 1, running: [{ command: "sleep", cwd: "/w/sleeping" }, { command: "?", cwd: "/w/unread" }], others: 1 });
  expect(await service.start(answer.plan.revision)).toBe("previous_move_running");
  expect((await read()).status).toEqual({ state: "idle" });
});

// the shell's own pid in front is not a shell in front: it may have been replaced by an editor or a command string
it("never counts or ends a terminal whose own pid runs an editor or a command string, or whose argv cannot be read", async () => {
  const shared = fakeCore();
  shared.terminals.push(
    terminal("idle", "m1"),
    terminal("editor", "m1", { pid: 100, name: "vim", argv: ["vim", "notes.md"] }),
    terminal("scripted", "m1", { pid: 100, name: "sh", argv: ["sh", "-c", "make; true"] }),
    terminal("bare", "m1", { pid: 100, name: "bash", argv: [] }),
  );
  const { service, read, offer } = world(shared);
  expect((await read()).previous).toEqual({ checked: true, shells: 1, running: [{ command: "vim", cwd: "/w/editor" }, { command: "sh", cwd: "/w/scripted" }, { command: "bash", cwd: "/w/bare" }], others: 0 });
  const shown = await offer();
  expect(shown.shells).toEqual([{ cwd: "/w/idle" }]);
  expect(await service.endPrevious(shown.token)).toMatchObject({ ended: 1, skipped: 0 });
  expect(shared.killed).toEqual(["idle"]);
});

// one line to the core, and each terminal read again on it right before its kill
it("ends on the line it looked on, reading each terminal again right before its kill", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("a", "m1"), terminal("b", "m1"));
  const { service, offer } = world(shared);
  const shown = await offer();
  const opened = shared.state.opened;
  const order: string[] = [];
  shared.hooks.before = (address) => {
    order.push(`get ${address}`);
    // the shell in `b` is replaced by an editor between the list and its kill
    if (address === "b") shared.terminals[1]!.foreground = { pid: 100, name: "vim", argv: ["vim"], cwd: "/w/b" };
  };
  expect(await service.endPrevious(shown.token)).toMatchObject({ ended: 1, skipped: 1 });
  expect(shared.state.opened - opened).toBe(1);
  expect(order).toEqual(["get a", "get b"]);
  expect(shared.killed).toEqual(["a"]);
});

// the confirm is for what was shown
it("ends exactly the shells it showed: refuses once the set changed, never adds one, and skips one that changed", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("idle", "m1"));
  const { service, offer } = world(shared);
  const first = await offer();
  shared.terminals.push(terminal("late", "m1"));
  expect(await service.endPrevious(first.token)).toBe("changed");
  expect(shared.killed).toEqual([]);
  // used once: asked again, it names both
  expect(await service.endPrevious(first.token)).toBe("no_offer");
  const second = await offer();
  expect(second.shells).toEqual([{ cwd: "/w/idle" }, { cwd: "/w/late" }]);
  shared.hooks.before = (address) => { if (address === "idle") shared.terminals[0]!.pid = 300; };
  expect(await service.endPrevious(second.token)).toMatchObject({ ended: 1, skipped: 1 });
  expect(shared.killed).toEqual(["late"]);
});

// two Ovis servers, one herdr-core
it("ends only the shells of moves this server's journals name, never another server's on the same herdr-core", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("mine", "m1"), terminal("theirs", "m9"));
  const here = world(shared, ["m1"]);
  const there = world(shared, ["m9"]);
  expect((await here.read()).previous).toEqual({ checked: true, shells: 1, running: [], others: 1 });
  const shown = await here.offer();
  expect(shown.shells).toEqual([{ cwd: "/w/mine" }]);
  expect(await here.service.endPrevious(shown.token)).toEqual({ ended: 1, skipped: 0, previous: { checked: true, shells: 0, running: [], others: 1 } });
  expect(shared.killed).toEqual(["mine"]);
  expect((await there.offer()).shells).toEqual([{ cwd: "/w/theirs" }]);
});

it("offers nothing to end when this server ran none of the moves left there", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("theirs", "m9"));
  const { service } = world(shared, []);
  expect(await service.prepareEndPrevious()).toBe("nothing_to_end");
  expect(shared.killed).toEqual([]);
});

// a herdr-core that could not be asked is not one with nothing left
it("refuses a move while herdr-core cannot be asked, says so, and moves once it answers again", async () => {
  const shared = fakeCore();
  shared.state.unreachable = true;
  const { service, read } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(answer.previous).toEqual({ checked: false });
  expect(await service.start(answer.plan.revision)).toBe("previous_move_unknown");
  expect(await service.prepareEndPrevious()).toBe("previous_move_unknown");
  shared.state.unreachable = false;
  expect((await read()).previous).toBeUndefined();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
});

it("takes a herdr-core that does not run for none, and moves", async () => {
  const shared = fakeCore();
  shared.state.none = true;
  const { service, read } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(answer.previous).toBeUndefined();
  expect(await service.start(answer.plan.revision)).toBeNull();
});

it("checks herdr-core again under the lock before building: another move's terminals that came after the first look stop it", async () => {
  const shared = fakeCore();
  const { service, read, built } = world(shared);
  const answer = await read();
  // the start's own first look finds none; another start then builds its copy before this one holds the lock
  shared.hooks.look = () => { shared.hooks.look = null; shared.terminals.push(terminal("raced", "m7")); };
  const rechecked = Promise.withResolvers<void>();
  shared.hooks.closed = () => { if (shared.state.closed === 3) rechecked.resolve(); };
  expect(await service.start(answer.plan.revision)).toBeNull();
  await rechecked.promise;
  expect((await read()).status).toEqual({ state: "rolled_back", reason: "previous_move_running", left: [] });
  expect(built).toEqual([]);
});

it("checks herdr-core again after a wait, before ending anything or building", async () => {
  const shared = fakeCore();
  const { service, read, built, pane } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  // while it waits, herdr-core can no longer be asked; then the pane's work ends and the move would go
  shared.state.unreachable = true;
  const rechecked = Promise.withResolvers<void>();
  const opened = shared.state.opened;
  const open = shared.core.open;
  shared.core.open = async () => { const line = open(); if (shared.state.opened > opened) rechecked.resolve(); return line; };
  pane.agent = null;
  pane.agent_status = undefined;
  await rechecked.promise.then(() => read());
  expect((await read()).status).toEqual({ state: "rolled_back", reason: "previous_move_unknown", left: [] });
  expect(built).toEqual([]);
});

it("refuses a second server's start while the first holds the lock, and a later one once the first's copy is there", async () => {
  const shared = fakeCore();
  const lock = join(mkdtempSync(join(tmpdir(), "ovis-runtime-move-lock-")), "runtime-move.sock");
  roots.push(join(lock, ".."));
  const first = world(shared, ["m1"], { busy: true, lock });
  const second = world(shared, ["m2"], { busy: true, lock });
  // both look while nothing is there; the first takes the lock and waits
  const [a, b] = await Promise.all([first.read(), second.read()]);
  expect([a.previous, b.previous]).toEqual([undefined, undefined]);
  const starts = await Promise.all([first.service.start(a.plan.revision), second.service.start(b.plan.revision)]);
  expect(starts.map(String).sort((a, b) => a.localeCompare(b))).toEqual(["locked", "null"]);
  // the one that held it lets go, with its copy built there
  for (const world_ of [first, second]) world_.service.cancel();
  shared.terminals.push(terminal("copy", "m1"));
  expect(await second.service.start(b.plan.revision)).toBe("previous_move_running");
});
