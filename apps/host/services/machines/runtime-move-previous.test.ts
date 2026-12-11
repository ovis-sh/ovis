import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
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

/** a terminal on the fake core: `front` is the pid in front of its shell (pid 1xx), null when the core names none */
const terminal = (address: string, front: { pid: number; name: string } | null, move: string | null = "m1"): MovedTerminal => ({
  address, cwd: `/${address}`, pid: 100, labels: move === null ? {} : { "ovis.move": move },
  foreground: front === null ? null : { ...front, argv: [front.name], cwd: `/${address}` },
});
const SHELL = { pid: 100, name: "bash" };

function world(busy = false) {
  const root = mkdtempSync(join(tmpdir(), "ovis-runtime-move-previous-"));
  roots.push(root);
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [],
    panes: [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: busy ? "codex" : null, agent_status: busy ? "working" : undefined }] } as unknown as SessionSnapshot;
  const terminals: MovedTerminal[] = [];
  const ended: string[] = [];
  let reads = 0;
  let unreachable = false;
  let beforeRead: (() => void) | null = null;
  const core: PreviousMoveCore = {
    live: async () => {
      reads++;
      beforeRead?.();
      if (unreachable) throw new Error("herdr-core did not answer");
      return terminals.map((entry) => structuredClone(entry));
    },
    end: async (addresses) => {
      ended.push(...addresses);
      terminals.splice(0, terminals.length, ...terminals.filter((entry) => !addresses.includes(entry.address)));
    },
  };
  const service = moveService({
    stateDir: join(root, "state"), port: 0, serving: () => "herdr", facts: () => facts, stores: {}, holdsPending: () => false,
    lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
    switchRuntime: () => null, accepted: () => true, switching: () => false, lock: { path: join(root, "runtime-move.sock") },
    previousCore: core,
    stopDeps: {
      snapshot: async () => snapshot,
      processInfo: async (paneId): Promise<PaneProcessInfo> => ({ pane_id: paneId, shell_pid: 7, foreground_process_group_id: 7, foreground_processes: [] }),
      sendKeys: async () => {}, signalGroup: () => {}, ownGroup: async () => 999, terminalGroup: async () => null,
    },
  });
  services.push(service);
  const read = async () => (await service.read()) as Extract<MovePlanResponse, { available: true }>;
  return { service, terminals, ended, read, reads: () => reads, setUnreachable: (on: boolean) => { unreachable = on; }, beforeRead: (fn: (() => void) | null) => { beforeRead = fn; } };
}

it("reports what an earlier move left running on herdr-core, and starts no second move beside it", async () => {
  const { service, terminals, read } = world();
  terminals.push(
    terminal("idle", SHELL),
    terminal("sleeping", { pid: 201, name: "sleep" }),
    terminal("agent", { pid: 202, name: "claude" }, "m0"),
    terminal("unread", null),
    // not a move's: never counted, never ended
    terminal("mine", SHELL, null),
  );
  const answer = await read();
  expect(answer.previous).toEqual({ shells: 1, running: [{ command: "sleep", cwd: "/sleeping" }, { command: "claude", cwd: "/agent" }, { command: "?", cwd: "/unread" }] });
  expect(await service.start(answer.plan.revision)).toBe("previous_move_running");
  expect((await read()).status).toEqual({ state: "idle" });
});

it("ends only the earlier move's terminals whose shell is in front, as the core lists them right before the end", async () => {
  const { service, terminals, ended, read, beforeRead } = world();
  terminals.push(terminal("idle", SHELL), terminal("sleeping", { pid: 201, name: "sleep" }), terminal("mine", SHELL, null));
  expect((await read()).previous).toEqual({ shells: 1, running: [{ command: "sleep", cwd: "/sleeping" }] });
  // between the person's look and the end: a command starts in the idle shell, and another idle shell of a move is listed
  beforeRead(() => {
    terminals[0]!.foreground = { pid: 203, name: "vim", argv: ["vim"], cwd: "/idle" };
    terminals.push(terminal("late", SHELL, "m2"));
    beforeRead(null);
  });
  expect(await service.endPrevious()).toEqual({ previous: { shells: 0, running: [{ command: "vim", cwd: "/idle" }, { command: "sleep", cwd: "/sleeping" }] } });
  expect(ended).toEqual(["late"]);
  expect(terminals.map((entry) => entry.address)).toEqual(["idle", "sleeping", "mine"]);
});

// a pane at work in each world that starts: the move waits, and builds nothing on a real core
it("moves once no terminal of an earlier move is left", async () => {
  const { service, terminals, read } = world(true);
  terminals.push(terminal("idle", SHELL));
  expect(await service.endPrevious()).toEqual({ previous: null });
  const answer = await read();
  expect(answer.previous).toBeUndefined();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
});

it("ends nothing while a move waits: its own terminals may be on the way", async () => {
  const { service, terminals, ended, read } = world(true);
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  terminals.push(terminal("idle", SHELL));
  expect(await service.endPrevious()).toBe("already_moving");
  expect(ended).toEqual([]);
});

it("does not hold the move when herdr-core cannot be asked, and ends nothing it cannot read", async () => {
  const { service, terminals, ended, read, setUnreachable } = world(true);
  terminals.push(terminal("idle", SHELL));
  setUnreachable(true);
  const answer = await read();
  expect(answer.previous).toBeUndefined();
  expect(await service.endPrevious().then(() => "ended", (error: Error) => error.message)).toBe("herdr-core did not answer");
  expect(ended).toEqual([]);
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
});
