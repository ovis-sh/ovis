import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Delivered, Link, Result, SubscribeParams } from "../../../packages/fap-link/link.ts";
import type { AgentStatus, HerdrPane } from "../../../packages/protocol/protocol.ts";
import * as collector from "../herdr-host/collector.ts";
import * as herdr from "../herdr/client.ts";
import { PendingInputs } from "../panes/pending-input.ts";
import { DeviceStore } from "../services/access/devices.ts";
import { DESKTOP_ACTIVITY_FILE, trackDesktopActivity } from "../services/desktop-activity.ts";
import { createThreadHub } from "../services/fap/thread-hub.ts";
import { createPushService } from "../services/notify/push.ts";
import { PreferenceStore } from "../services/preferences.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { UsageService } from "../services/usage/usage.ts";
import { createStatusHub } from "./status.ts";
import { createFapStatusBridge, FAP_SEEN_EPOCH, fapTarget } from "./status-fap.ts";

interface ControlledStream {
  push(event: Delivered): void;
  end(): void;
}

function controlledLink(): { link: Link; streamOf: (thread: string) => ControlledStream } {
  const streams = new Map<string, { queue: Delivered[]; wake?: () => void; done: boolean }>();
  const getStream = (thread: string) => {
    let s = streams.get(thread);
    if (s === undefined) {
      s = { queue: [], done: false };
      streams.set(thread, s);
    }
    return s;
  };
  const link: Link = {
    async hello() {
      return {
        link: 1,
        ops: ["thread_create", "thread_send", "thread_read"],
        access: "operate",
        preset_ceiling: "auto",
        host_id: "00000000-0000-4000-8000-00000000fa77",
        skill_head: "test",
      };
    },
    async call(op, params): Promise<Result> {
      const record = params as Record<string, unknown>;
      if (op === "thread_send") return { kind: "ok", thread: typeof record["thread"] === "string" ? record["thread"] : "t1", turn_id: "turn-1" };
      if (op === "thread_create") return { kind: "ok", thread: "t-new", turn_id: "turn-1" };
      return { kind: "ok" };
    },
    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      const s = getStream(params.thread);
      return {
        [Symbol.asyncIterator]() {
          return {
            async next(): Promise<IteratorResult<Delivered>> {
              while (true) {
                if (s.queue.length > 0) return { done: false, value: s.queue.shift()! };
                if (s.done || params.signal?.aborted) return { done: true, value: undefined };
                await new Promise<void>((resolve) => {
                  s.wake = resolve;
                  params.signal?.addEventListener("abort", () => resolve(), { once: true });
                });
                s.wake = undefined;
              }
            },
            async return(): Promise<IteratorResult<Delivered>> {
              return { done: true, value: undefined };
            },
          };
        },
      };
    },
    async close() {},
  };
  return {
    link,
    streamOf(thread) {
      const s = getStream(thread);
      return {
        push(event) { s.queue.push(event); s.wake?.(); },
        end() { s.done = true; s.wake?.(); },
      };
    },
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-status-fap-"));
  dirs.push(dir);
  return dir;
}

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for condition");
    await Bun.sleep(5);
  }
}

describe("core/status-fap ThreadHub wiring", () => {
  it("reports active FAP turns into desktop-activity and notifies on active_changed", async () => {
    const dir = tempDir();
    const { link, streamOf } = controlledLink();
    const hub = createThreadHub(link);
    let changedCalls = 0;
    const activityPath = join(dir, DESKTOP_ACTIVITY_FILE);
    const activity = trackDesktopActivity({
      path: activityPath,
      working: async () => hub.activeCount(),
    });
    const statusCalls: Array<{ paneId: string; status: AgentStatus }> = [];
    const bridge = createFapStatusBridge({
      hub,
      push: {
        assume: () => {},
        onStatus: async (paneId, status) => { statusCalls.push({ paneId, status }); },
        onFailed: async () => {},
      },
      onActivityChanged: () => {
        changedCalls += 1;
        activity.changed();
      },
      logPushError: () => {},
    });

    try {
      await activity.refresh();
      expect(JSON.parse(readFileSync(activityPath, "utf8"))).toEqual({ working: 0 });

      await hub.call("thread_send", { thread: "t-awake", prompt: "run" });
      const stream = streamOf("t-awake");
      stream.push({ kind: "cursor", seq: 0 });
      stream.push({ kind: "turn_started", seq: 1, turn_id: "turn-1", at: "2026-12-11T00:00:00Z", model: "gpt-5" });
      await until(() => hub.activeCount() === 1 && changedCalls === 1);

      expect(hub.activeCount()).toBe(1);
      expect(changedCalls).toBe(1);
      await activity.refresh();
      expect(JSON.parse(readFileSync(activityPath, "utf8"))).toEqual({ working: 1 });

      stream.push({ kind: "turn_ended", seq: 2, turn_id: "turn-1", at: "2026-12-11T00:00:01Z", status: "success", response: "ok" });
      stream.push({ kind: "idle", seq: 3 });
      await until(() => hub.activeCount() === 0 && changedCalls === 2);

      expect(hub.activeCount()).toBe(0);
      expect(changedCalls).toBe(2);
      await activity.refresh();
      expect(JSON.parse(readFileSync(activityPath, "utf8"))).toEqual({ working: 0 });
      expect(statusCalls).toEqual([
        { paneId: fapTarget("t-awake"), status: "working" },
        { paneId: fapTarget("t-awake"), status: "done" },
      ]);
    } finally {
      bridge.stop();
      activity.stop();
      await hub.close();
    }
  });

  it("auto-releases takeover write-locks on pane exit, status sweeps, and holder loss", async () => {
    const { link } = controlledLink();
    const hub = createThreadHub(link);
    const bridge = createFapStatusBridge({
      hub,
      push: { assume: () => {}, onStatus: async () => {}, onFailed: async () => {} },
      onActivityChanged: () => {},
      logPushError: () => {},
    });

    try {
      hub.lockThreadForPane("t-1", "pane-1");
      hub.lockThreadForPane("t-2", "pane-2");
      hub.lockThreadForPane("t-3", "pane-3");

      const pane = (pane_id: string): Pick<HerdrPane, "pane_id"> => ({ pane_id });

      // First baseline sees pane-1, pane-2, pane-3.
      expect(bridge.reconcilePanes([pane("pane-1"), pane("pane-2"), pane("pane-3")], new Set())).toEqual([]);
      expect(hub.isWriteLocked("t-1")).toBe(true);
      expect(hub.isWriteLocked("t-2")).toBe(true);

      // Direct pane exit releases pane-1 immediately.
      expect(bridge.paneGone("pane-1")).toEqual(["t-1"]);
      expect(hub.isWriteLocked("t-1")).toBe(false);

      // Next sweep drops pane-2 (workspace/tab closed without pane-ended event).
      expect(bridge.reconcilePanes([pane("pane-3")], new Set())).toEqual(["t-2"]);
      expect(hub.isWriteLocked("t-2")).toBe(false);
      expect(hub.isWriteLocked("t-3")).toBe(true);

      // Holder loss / herdr replacement clears remaining tracked panes.
      expect(bridge.clearPanes()).toEqual(["t-3"]);
      expect(hub.isWriteLocked("t-3")).toBe(false);
    } finally {
      bridge.stop();
      await hub.close();
    }
  });

  it("bridges turn_ended (done/failed), V2 requests (permission/input), push.gone preservation, and seen silencing", async () => {
    const dir = tempDir();
    const { link, streamOf } = controlledLink();
    const hub = createThreadHub(link);

    const statusEvents: Array<{ paneId: string; status: AgentStatus }> = [];
    const failedEvents: string[] = [];
    const realPush = createPushService({
      stateDir: dir,
      timing: { short: 10, long: 10, longTurn: 0 },
      lookupPane: async (paneId) => bridge.lookupPane(paneId),
      lookupPrompt: async () => null,
      inUse: () => false,
    });
    const wrappedPush = {
      assume: (paneId: string, status: AgentStatus) => realPush.assume(paneId, status),
      onStatus: async (paneId: string, status: AgentStatus, machineId?: string, reported?: AgentStatus) => {
        statusEvents.push({ paneId, status });
        await realPush.onStatus(paneId, status, machineId, reported);
      },
      onFailed: async (paneId: string, machineId?: string) => {
        failedEvents.push(paneId);
        await realPush.onFailed(paneId, machineId);
      },
    };

    const bridge = createFapStatusBridge({
      hub,
      push: wrappedPush,
      onActivityChanged: () => {},
      logPushError: () => {},
    });

    try {
      await hub.call("thread_send", { thread: "t-req", prompt: "go" });
      const stream = streamOf("t-req");
      stream.push({ kind: "cursor", seq: 0 });
      stream.push({ kind: "turn_started", seq: 1, turn_id: "turn-1", at: "2026-12-11T00:00:00Z", model: "claude" });
      stream.push({
        v: 2,
        kind: "request",
        seq: 2,
        turn_id: "turn-1",
        at: "2026-12-11T00:00:01Z",
        request_id: "req-1",
        request_kind: "approval",
        approval_kind: "exec",
        title: "Approve git push",
        blocking: true,
      } as unknown as Delivered);
      await until(() => statusEvents.length === 2);

      expect(bridge.lookupPane(fapTarget("t-req"))).toEqual({ title: "Approve git push", agent_kind: "permission" });

      // Herdr pane sweeps must not forget fap:<threadId> state in PushService.
      realPush.gone([], new Set());

      stream.push({
        v: 2,
        kind: "request_resolved",
        seq: 3,
        turn_id: "turn-1",
        at: "2026-12-11T00:00:02Z",
        request_id: "req-1",
        outcome: "approved",
      } as unknown as Delivered);
      stream.push({
        kind: "turn_ended",
        seq: 4,
        turn_id: "turn-1",
        at: "2026-12-11T00:00:03Z",
        status: "error",
        response: "",
        error: "boom",
      });
      stream.push({ kind: "idle", seq: 5 });
      await until(() => failedEvents.length === 1 && statusEvents.length === 4);

      expect(statusEvents).toEqual([
        { paneId: fapTarget("t-req"), status: "working" },
        { paneId: fapTarget("t-req"), status: "blocked" },
        { paneId: fapTarget("t-req"), status: "working" },
        { paneId: fapTarget("t-req"), status: "idle" },
      ]);
      expect(failedEvents).toEqual([fapTarget("t-req")]);

      // Seen receipt for a finished FAP thread transitions push to idle (silencing pending done alerts) without touching regular panes.
      bridge.seen({ pc: "local", pane: fapTarget("t-done") });
      bridge.seen({ pc: "local", pane: "regular-pane-1" });
      expect(statusEvents.at(-1)).toEqual({ paneId: fapTarget("t-done"), status: "idle" });
      expect(FAP_SEEN_EPOCH).toBe("fap");
    } finally {
      bridge.stop();
      await hub.close();
    }
  });

  it("wires createStatusHub end-to-end for desktop-activity working count and pane-disappearance auto-unlock", async () => {
    const dir = tempDir();
    const { link, streamOf } = controlledLink();
    const hub = createThreadHub(link);
    let collectorHandlers: collector.StatusCollectorHandlers | undefined;
    const collectSpy = spyOn(collector, "startStatusCollector").mockImplementation((h) => {
      collectorHandlers = h;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} };
    });
    const snapSpy = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
      agents: [], layouts: [], panes: [], protocol: 1, tabs: [], version: "test", workspaces: [],
    } as never);

    let identity = "herdr-1";
    const status = createStatusHub({
      options: {
        stateDir: dir,
        machines: false,
        desktopActivity: true,
        fapHub: hub,
        herdrIdentity: () => identity,
        cardTimer: () => () => {},
      },
      devices: new DeviceStore(dir),
      preferences: new PreferenceStore(dir),
      clients: new Set(),
      present: new Set(),
      pending: new PendingInputs(() => {}),
      drainPending: () => {},
      holdPendingPane: () => {},
      usage: { invalidate() {} } as unknown as UsageService,
      usageLogin: { ended: () => null, forgetPanes() {} } as unknown as UsageLoginService,
    });

    try {
      const activityPath = join(dir, DESKTOP_ACTIVITY_FILE);
      await hub.call("thread_send", { thread: "t-hub-awake", prompt: "work" });
      const stream = streamOf("t-hub-awake");
      stream.push({ kind: "cursor", seq: 0 });
      stream.push({ kind: "turn_started", seq: 1, turn_id: "turn-1", at: "2026-12-11T00:00:00Z", model: "codex" });

      await until(() => existsSync(activityPath) && (JSON.parse(readFileSync(activityPath, "utf8")) as { working: number }).working === 1, 3_000);
      expect(JSON.parse(readFileSync(activityPath, "utf8"))).toEqual({ working: 1 });

      // Lock two threads on panes and verify status sweep + onPaneEnded auto-unlock them.
      hub.lockThreadForPane("t-lock-a", "p-a");
      hub.lockThreadForPane("t-lock-b", "p-b");
      const basePane = (pane_id: string): HerdrPane => ({
        pane_id, workspace_id: "w1", tab_id: "t1", terminal_id: pane_id,
        cwd: "/tmp", terminal_title: pane_id, agent: null, agent_status: "idle",
      } as unknown as HerdrPane);
      collectorHandlers?.onBaseline([basePane("p-a"), basePane("p-b")], new Set(), Date.now(), new Map(), []);
      expect(hub.isWriteLocked("t-lock-a")).toBe(true);
      expect(hub.isWriteLocked("t-lock-b")).toBe(true);

      collectorHandlers?.onPaneEnded("p-a");
      expect(hub.isWriteLocked("t-lock-a")).toBe(false);
      expect(hub.isWriteLocked("t-lock-b")).toBe(true);

      collectorHandlers?.onBaseline([], new Set(), Date.now(), new Map(), []);
      expect(hub.isWriteLocked("t-lock-b")).toBe(false);

      // onResync and onHolderLost also reconcile / clear tracked pane locks via attachFapCollectorHooks.
      hub.lockThreadForPane("t-lock-c", "p-c");
      hub.lockThreadForPane("t-lock-d", "p-d");
      collectorHandlers?.onResync?.([basePane("p-c"), basePane("p-d")], new Set(), Date.now());
      expect(hub.isWriteLocked("t-lock-c")).toBe(true);
      collectorHandlers?.onResync?.([basePane("p-d")], new Set(), Date.now());
      expect(hub.isWriteLocked("t-lock-c")).toBe(false);
      expect(hub.isWriteLocked("t-lock-d")).toBe(true);
      collectorHandlers?.onHolderLost?.();
      expect(hub.isWriteLocked("t-lock-d")).toBe(false);

      // Herdr replacement releases pane locks without closing the shared fapHub.
      hub.lockThreadForPane("t-lock-e", "p-e");
      collectorHandlers?.onBaseline([basePane("p-e")], new Set(), Date.now(), new Map(), []);
      expect(hub.isWriteLocked("t-lock-e")).toBe(true);
      identity = "herdr-2";
      status.captureLifetime();
      expect(hub.isWriteLocked("t-lock-e")).toBe(false);

      stream.push({ kind: "turn_ended", seq: 2, turn_id: "turn-1", at: "2026-12-11T00:00:01Z", status: "success", response: "done" });
      stream.push({ kind: "idle", seq: 3 });
      await until(() => (JSON.parse(readFileSync(activityPath, "utf8")) as { working: number }).working === 0, 3_000);
      expect(JSON.parse(readFileSync(activityPath, "utf8"))).toEqual({ working: 0 });
    } finally {
      clearInterval(status.waitTimer);
      status.collector.stop();
      status.omo.stop();
      status.gjc.stop();
      status.letta.stop();
      status.claudeAgents.stop();
      status.opencodeAgents.stop();
      status.taskAgents.stop();
      status.plans.stop();
      collectSpy.mockRestore();
      snapSpy.mockRestore();
      await hub.close();
    }
  });
});
