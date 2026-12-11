import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Delivered, Link, Result, SubscribeParams } from "../../../packages/fap-link/link.ts";
import type { AgentStatus, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { DEFAULT_ALERTS } from "../../../packages/protocol/notify-policy.ts";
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
import { createFapStatusBridge, FAP_HANDOFF_LOCKS_FILE, FAP_SEEN_EPOCH, fapTarget, type ReconcilableFapPane } from "./status-fap.ts";

interface ControlledStream {
  push(event: Delivered): void;
  end(): void;
}

function controlledLink(): { link: Link; streamOf: (thread: string) => ControlledStream; openNewStream: (thread: string) => ControlledStream } {
  const streams = new Map<string, { queue: Delivered[]; wake?: () => void; done: boolean; taken: boolean }[]>();
  const ensureList = (thread: string) => {
    let list = streams.get(thread);
    if (list === undefined) {
      list = [];
      streams.set(thread, list);
    }
    return list;
  };
  const makeSlot = () => ({ queue: [] as Delivered[], wake: undefined as (() => void) | undefined, done: false, taken: false });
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
      if (op === "thread_read") return { kind: "ok", id: typeof record["thread"] === "string" ? record["thread"] : "t1" };
      if (op === "thread_send") return { kind: "ok", thread: typeof record["thread"] === "string" ? record["thread"] : "t1", turn_id: "turn-1" };
      if (op === "thread_create") return { kind: "ok", thread: "t-new", turn_id: "turn-1" };
      return { kind: "ok" };
    },
    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      const list = ensureList(params.thread);
      const untaken = list.find((candidate) => !candidate.taken);
      const s = untaken ?? (() => { const n = makeSlot(); list.push(n); return n; })();
      s.taken = true;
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
      const list = ensureList(thread);
      const s = list.length > 0 ? list[list.length - 1]! : (() => { const n = makeSlot(); list.push(n); return n; })();
      return {
        push(event) { s.queue.push(event); s.wake?.(); },
        end() { s.done = true; s.wake?.(); },
      };
    },
    openNewStream(thread) {
      const list = ensureList(thread);
      const s = makeSlot();
      list.push(s);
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

/** Event-driven waiter backed by explicit callback notifications (zero polling / zero fixed sleeps). */
function createSignal() {
  const waiters = new Set<() => void>();
  return {
    notify() {
      for (const wake of [...waiters]) {
        waiters.delete(wake);
        wake();
      }
    },
    async waitUntil(predicate: () => boolean): Promise<void> {
      while (!predicate()) {
        await new Promise<void>((resolve) => { waiters.add(resolve); });
      }
    },
  };
}

/** Event-driven waiter for a JSON file under `dir` matching `predicate` via `fs.watch`. */
async function waitForJsonFile<T>(dir: string, filePath: string, predicate: (value: T) => boolean): Promise<T> {
  const tryRead = (): T | undefined => {
    try {
      return JSON.parse(readFileSync(filePath, "utf8")) as T;
    } catch {
      return undefined;
    }
  };
  const immediate = tryRead();
  if (immediate !== undefined && predicate(immediate)) return immediate;
  return await new Promise<T>((resolve, reject) => {
    const watcher = watch(dir, () => {
      const current = tryRead();
      if (current !== undefined && predicate(current)) {
        watcher.close();
        resolve(current);
      }
    });
    watcher.on("error", (err) => {
      watcher.close();
      reject(err);
    });
    const afterWatch = tryRead();
    if (afterWatch !== undefined && predicate(afterWatch)) {
      watcher.close();
      resolve(afterWatch);
    }
  });
}

describe("core/status-fap ThreadHub wiring", () => {
  it("reports active FAP turns into desktop-activity and notifies on active_changed", async () => {
    const dir = tempDir();
    const { link, streamOf } = controlledLink();
    const hub = createThreadHub(link);
    const signal = createSignal();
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
        onStatus: async (paneId, status) => {
          statusCalls.push({ paneId, status });
          signal.notify();
        },
        onFailed: async () => {},
      },
      onActivityChanged: () => {
        changedCalls += 1;
        activity.changed();
        signal.notify();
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
      await signal.waitUntil(() => hub.activeCount() === 1 && changedCalls === 1 && statusCalls.length === 1);

      expect(hub.activeCount()).toBe(1);
      expect(changedCalls).toBe(1);
      await activity.refresh();
      expect(JSON.parse(readFileSync(activityPath, "utf8"))).toEqual({ working: 1 });

      stream.push({ kind: "turn_ended", seq: 2, turn_id: "turn-1", at: "2026-12-11T00:00:01Z", status: "success", response: "ok" });
      stream.push({ kind: "idle" });
      await signal.waitUntil(() => hub.activeCount() === 0 && changedCalls === 2 && statusCalls.length === 2);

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

  it("reconciles takeover write-locks on pane exit, sweeps, restart recovery, and tombstones without dropping locks on transient holder loss", async () => {
    const dir = tempDir();
    const lockStatePath = join(dir, FAP_HANDOFF_LOCKS_FILE);
    const { link } = controlledLink();
    const hub = createThreadHub(link, { lockStatePath, herdrIdentity: () => "core-test" });
    const bridge = createFapStatusBridge({
      hub,
      push: { assume: () => {}, onStatus: async () => {}, onFailed: async () => {} },
      onActivityChanged: () => {},
      logPushError: () => {},
      herdrIdentity: () => "core-test",
    });

    try {
      hub.lockThreadForPane("t-1", "pane-1");
      hub.lockThreadForPane("t-2", "pane-2");
      hub.lockThreadForPane("t-3", "pane-3");

      const pane = (pane_id: string, extra?: Partial<ReconcilableFapPane>): ReconcilableFapPane => ({ pane_id, ...extra });

      // First baseline sees pane-1, pane-2, pane-3 with matching thread + mode labels.
      expect(bridge.reconcilePanes([
        pane("pane-1", { fap_thread: "t-1", fap_handoff_mode: "takeover" }),
        pane("pane-2", { fap_thread: "t-2", fap_handoff_mode: "takeover" }),
        pane("pane-3", { fap_thread: "t-3", fap_handoff_mode: "takeover" }),
      ], new Set())).toEqual([]);
      expect(hub.isWriteLocked("t-1")).toBe(true);
      expect(hub.isWriteLocked("t-2")).toBe(true);

      // Direct pane exit releases pane-1 immediately.
      expect(bridge.paneGone("pane-1")).toEqual(["t-1"]);
      expect(hub.isWriteLocked("t-1")).toBe(false);

      // Next sweep drops pane-2 (workspace/tab closed without pane-ended event).
      expect(bridge.reconcilePanes([pane("pane-3", { fap_thread: "t-3", fap_handoff_mode: "takeover" })], new Set())).toEqual(["t-2"]);
      expect(hub.isWriteLocked("t-2")).toBe(false);
      expect(hub.isWriteLocked("t-3")).toBe(true);

      // Transient holder loss preserves takeover locks until baseline confirms pane exit.
      expect(bridge.clearPanes()).toEqual([]);
      expect(hub.isWriteLocked("t-3")).toBe(true);

      // Explicit release records a tombstone so live-pane reconciliation never re-locks pane-3.
      expect(hub.unlockMatching("t-3", "pane-3")).toBe("released");
      expect(hub.isWriteLocked("t-3")).toBe(false);
      bridge.reconcilePanes([pane("pane-3", { fap_thread: "t-3", fap_handoff_mode: "takeover" })], new Set());
      expect(hub.isWriteLocked("t-3")).toBe(false);

      // Unreleased live hc pane bearing takeover labels is recovered cleanly (e.g. after Ovis restart).
      bridge.reconcilePanes([
        pane("pane-3", { fap_thread: "t-3", fap_handoff_mode: "takeover" }),
        pane("pane-4", { fap_thread: "t-4", fap_handoff_mode: "takeover" }),
      ], new Set());
      expect(hub.isWriteLocked("t-3")).toBe(false);
      expect(hub.lockedPaneOf("t-4")).toBe("pane-4");
    } finally {
      bridge.stop();
      await hub.close();
    }
  });

  it("never fires PushService or failure webhooks when replaying an old failed thread twice, but fires exactly once on the next live failure (A1-6)", async () => {
    const { link, openNewStream } = controlledLink();
    const hub = createThreadHub(link);
    const signal = createSignal();
    const statusCalls: Array<{ paneId: string; status: AgentStatus }> = [];
    const failedCalls: string[] = [];

    const bridge = createFapStatusBridge({
      hub,
      push: {
        assume: () => {},
        onStatus: async (paneId, status) => { statusCalls.push({ paneId, status }); signal.notify(); },
        onFailed: async (paneId) => { failedCalls.push(paneId); signal.notify(); },
      },
      onActivityChanged: () => {},
      logPushError: () => {},
    });

    try {
      // Cold replay #1 of an old failed thread (with replay_complete).
      const replay1 = openNewStream("t-old-fail");
      replay1.push({ kind: "cursor", seq: 10 });
      replay1.push({ kind: "turn_started", seq: 8, turn_id: "turn-old", at: "2026-12-10T00:00:00Z", model: "claude" });
      replay1.push({ kind: "turn_ended", seq: 9, turn_id: "turn-old", at: "2026-12-10T00:00:05Z", status: "error", response: "", error: "historical boom" });
      replay1.push({ v: 2, kind: "replay_complete", seq: 10, turn_id: "turn-old", at: "2026-12-10T00:00:06Z" } as unknown as Delivered);
      replay1.push({ kind: "idle" });
      replay1.end();

      const seen1: Delivered[] = [];
      for await (const ev of hub.subscribe({ thread: "t-old-fail", replay: true, until_idle: true })) {
        seen1.push(ev);
      }
      expect(seen1.length).toBeGreaterThanOrEqual(4);
      expect(failedCalls).toEqual([]);
      expect(statusCalls).toEqual([]);

      // Cold replay #2 of the same old failed thread (even without replay_complete).
      const replay2 = openNewStream("t-old-fail");
      replay2.push({ kind: "cursor", seq: 10 });
      replay2.push({ kind: "turn_started", seq: 8, turn_id: "turn-old", at: "2026-12-10T00:00:00Z", model: "claude" });
      replay2.push({ kind: "turn_ended", seq: 9, turn_id: "turn-old", at: "2026-12-10T00:00:05Z", status: "error", response: "", error: "historical boom" });
      replay2.push({ kind: "idle" });
      replay2.end();

      for await (const _ev of hub.subscribe({ thread: "t-old-fail", replay: true, until_idle: true })) {
        // drain
      }
      expect(failedCalls).toEqual([]);
      expect(statusCalls).toEqual([]);

      // Resumed subscription with from_seq > 0 replaying an old failure BEFORE replay_complete -> 0 alerts; live failure AFTER -> 1 alert.
      const resumedStream = openNewStream("t-resumed-fail");
      resumedStream.push({ kind: "cursor", seq: 3 });
      resumedStream.push({ kind: "turn_ended", seq: 5, turn_id: "turn-old", at: "2026-12-10T00:00:05Z", status: "error", response: "", error: "old resumed" });
      resumedStream.push({ v: 2, kind: "replay_complete", seq: 5, turn_id: "turn-old", at: "2026-12-10T00:00:06Z" } as unknown as Delivered);
      resumedStream.push({ kind: "turn_ended", seq: 6, turn_id: "turn-live", at: "2026-12-11T00:00:05Z", status: "error", response: "", error: "live after resume" });
      resumedStream.push({ kind: "idle" });
      resumedStream.end();
      for await (const _ev of hub.subscribe({ thread: "t-resumed-fail", from_seq: 4, until_idle: true })) {
        // drain
      }
      await signal.waitUntil(() => failedCalls.includes(fapTarget("t-resumed-fail")));
      expect(failedCalls.filter((id) => id === fapTarget("t-resumed-fail"))).toEqual([fapTarget("t-resumed-fail")]);

      // Now a NEW live failure happens on seq 11..12: MUST fire exactly 1 push/webhook call!
      const liveStream = openNewStream("t-old-fail");
      const liveSub = hub.subscribe({ thread: "t-old-fail", until_idle: true })[Symbol.asyncIterator]();
      liveStream.push({ kind: "cursor", seq: 10 });
      liveStream.push({ kind: "turn_started", seq: 11, turn_id: "turn-live", at: "2026-12-11T00:00:00Z", model: "claude" });
      liveStream.push({ kind: "turn_ended", seq: 12, turn_id: "turn-live", at: "2026-12-11T00:00:05Z", status: "error", response: "", error: "new live failure" });
      liveStream.push({ kind: "idle" });
      liveStream.end();

      while (!(await liveSub.next()).done) {
        // drain live stream
      }
      await signal.waitUntil(() => failedCalls.includes(fapTarget("t-old-fail")));
      expect(failedCalls.filter((id) => id === fapTarget("t-old-fail"))).toEqual([fapTarget("t-old-fail")]);
      expect(statusCalls.filter((c) => c.paneId === fapTarget("t-old-fail"))).toEqual([
        { paneId: fapTarget("t-old-fail"), status: "working" },
        { paneId: fapTarget("t-old-fail"), status: "idle" },
      ]);
    } finally {
      bridge.stop();
      await hub.close();
    }
  });

  it("bridges turn_ended (done/failed), V2 requests (permission/input), push.gone preservation, and seen silencing", async () => {
    const dir = tempDir();
    const { link, streamOf } = controlledLink();
    const hub = createThreadHub(link);
    const signal = createSignal();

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
        signal.notify();
      },
      onFailed: async (paneId: string, machineId?: string) => {
        failedEvents.push(paneId);
        await realPush.onFailed(paneId, machineId);
        signal.notify();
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
      await signal.waitUntil(() => statusEvents.length === 2);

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
      stream.push({ kind: "idle" });
      await signal.waitUntil(() => failedEvents.length === 1 && statusEvents.length === 4);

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
    let identity = "herdr-1";
    const hub = createThreadHub(link, { herdrIdentity: () => identity });
    let collectorHandlers: collector.StatusCollectorHandlers | undefined;
    const collectSpy = spyOn(collector, "startStatusCollector").mockImplementation((h) => {
      collectorHandlers = h;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} };
    });
    const snapSpy = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
      agents: [], layouts: [], panes: [], protocol: 1, tabs: [], version: "test", workspaces: [],
    } as never);

    const status = createStatusHub({
      options: {
        stateDir: dir,
        machines: false,
        desktopActivity: true,
        experimentalFapHandoff: true,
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

      expect(await waitForJsonFile<{ working: number }>(dir, activityPath, (v) => v.working === 1)).toEqual({ working: 1 });

      // Lock two threads on panes and verify status sweep + onPaneEnded auto-unlock them.
      hub.lockThreadForPane("t-lock-a", "p-a");
      hub.lockThreadForPane("t-lock-b", "p-b");
      const basePane = (pane_id: string, fap_thread?: string, fap_handoff_mode?: string): HerdrPane => ({
        pane_id, workspace_id: "w1", tab_id: "t1", terminal_id: pane_id,
        cwd: "/tmp", terminal_title: pane_id, agent: null, agent_status: "idle",
        ...(fap_thread === undefined ? {} : { fap_thread }),
        ...(fap_handoff_mode === undefined ? {} : { fap_handoff_mode }),
      } as unknown as HerdrPane);
      collectorHandlers?.onBaseline([
        basePane("p-a", "t-lock-a", "takeover"),
        basePane("p-b", "t-lock-b", "takeover"),
      ], new Set(), Date.now(), new Map(), []);
      expect(hub.isWriteLocked("t-lock-a")).toBe(true);
      expect(hub.isWriteLocked("t-lock-b")).toBe(true);

      collectorHandlers?.onPaneEnded("p-a");
      expect(hub.isWriteLocked("t-lock-a")).toBe(false);
      expect(hub.isWriteLocked("t-lock-b")).toBe(true);

      collectorHandlers?.onBaseline([], new Set(), Date.now(), new Map(), []);
      expect(hub.isWriteLocked("t-lock-b")).toBe(false);

      // onResync reconciles disappeared panes; transient onHolderLost preserves takeover locks until next baseline.
      hub.lockThreadForPane("t-lock-c", "p-c");
      hub.lockThreadForPane("t-lock-d", "p-d");
      collectorHandlers?.onResync?.([
        basePane("p-c", "t-lock-c", "takeover"),
        basePane("p-d", "t-lock-d", "takeover"),
      ], new Set(), Date.now());
      expect(hub.isWriteLocked("t-lock-c")).toBe(true);
      collectorHandlers?.onResync?.([basePane("p-d", "t-lock-d", "takeover")], new Set(), Date.now());
      expect(hub.isWriteLocked("t-lock-c")).toBe(false);
      expect(hub.isWriteLocked("t-lock-d")).toBe(true);
      collectorHandlers?.onHolderLost?.();
      expect(hub.isWriteLocked("t-lock-d")).toBe(true);

      // Herdr replacement releases pane locks without closing the shared fapHub.
      hub.lockThreadForPane("t-lock-e", "p-e");
      collectorHandlers?.onBaseline([basePane("p-e", "t-lock-e", "takeover")], new Set(), Date.now(), new Map(), []);
      expect(hub.isWriteLocked("t-lock-e")).toBe(true);
      identity = "herdr-2";
      status.captureLifetime();
      expect(hub.isWriteLocked("t-lock-e")).toBe(false);

      stream.push({ kind: "turn_ended", seq: 2, turn_id: "turn-1", at: "2026-12-11T00:00:01Z", status: "success", response: "done" });
      stream.push({ kind: "idle" });
      expect(await waitForJsonFile<{ working: number }>(dir, activityPath, (v) => v.working === 0)).toEqual({ working: 0 });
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

  it("constructs no ThreadHub, performs zero lock-file I/O, and does not hook the collector when experimentalFapHandoff is off (default)", async () => {
    const dir = tempDir();
    const lockPath = join(dir, FAP_HANDOFF_LOCKS_FILE);
    const { statSync, writeFileSync } = await import("node:fs");
    const corruptContent = "{corrupt-lock-leftover";
    writeFileSync(lockPath, corruptContent, "utf8");
    const mtimeBefore = statSync(lockPath).mtimeMs;

    const collectSpy = spyOn(collector, "startStatusCollector").mockImplementation(() => ({
      ready: Promise.resolve(),
      structureReady: Promise.resolve(),
      focusReady: Promise.resolve(),
      trackPane() {},
      refresh() {},
      stop() {},
    }));
    const snapSpy = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
      agents: [], layouts: [], panes: [], protocol: 1, tabs: [], version: "test", workspaces: [],
    } as never);

    const status = createStatusHub({
      options: {
        stateDir: dir,
        machines: false,
        herdrIdentity: () => "herdr-off",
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
      expect(status.fapHub).toBeUndefined();
      expect(readFileSync(lockPath, "utf8")).toBe(corruptContent);
      expect(statSync(lockPath).mtimeMs).toBe(mtimeBefore);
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
    }
  });

  it("suppresses push and webhook deliveries for owner-only panes to open-LAN subscribers while keeping owner deliveries", async () => {
    const dir = tempDir();
    const { createAlertWebhook } = await import("../services/notify/alert-webhook.ts");
    const receivedWebhook: unknown[] = [];
    const receivedPush: string[] = [];
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/webhook") {
          receivedWebhook.push(await req.json());
          return new Response("ok", { status: 200 });
        }
        receivedPush.push(pathname);
        return new Response("ok", { status: 201 });
      },
    });
    const baseUrl = `http://127.0.0.1:${srv.port}`;

    try {
      const isOwnerOnlyPane = (paneId: string) => paneId === "pane-secret";
      const webhook = createAlertWebhook({ stateDir: dir, loopbackHttp: true, isOwnerOnlyPane });
      const alertPrefs = { ...DEFAULT_ALERTS, done: "always" as const };
      // Save webhook as open-LAN visitor (owner === undefined).
      webhook.save({ preset: "json", url: `${baseUrl}/webhook`, alerts: alertPrefs }, undefined, undefined);

      const push = createPushService({
        stateDir: dir,
        loopbackHttp: true,
        timing: { short: 0, long: 0, longTurn: 0 },
        webhook,
        isOwnerOnlyPane,
        lookupPane: async (paneId) => ({ title: paneId === "pane-secret" ? "Secret Handoff Title" : "Public Pane" }),
        lookupPrompt: async () => null,
        inUse: () => false,
      });

      const subKey = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
      // Use real ECDH keys via crypto so web-push encrypts cleanly.
      const { createECDH } = await import("node:crypto");
      const ecdh1 = createECDH("prime256v1");
      ecdh1.generateKeys();
      const ecdh2 = createECDH("prime256v1");
      ecdh2.generateKeys();
      // Open-LAN subscriber (device_id === undefined) + owner subscriber (device_id === null).
      push.subscribe({ endpoint: `${baseUrl}/push-open`, keys: { p256dh: ecdh1.getPublicKey("base64url"), auth: subKey.auth } }, alertPrefs, undefined);
      push.subscribe({ endpoint: `${baseUrl}/push-owner`, keys: { p256dh: ecdh2.getPublicKey("base64url"), auth: subKey.auth } }, alertPrefs, null);

      // Fire blocked + failed + ended alerts for the owner-only pane.
      push.assume("pane-secret", "working");
      await push.onStatus("pane-secret", "blocked", "local", "blocked");
      await push.settled();
      await push.onFailed("pane-secret", "local");
      await push.settled();
      await push.onEnded("pane-secret", "local");
      await webhook.settled();

      expect(receivedPush).toContain("/push-owner");
      expect(receivedPush).not.toContain("/push-open");
      expect(receivedWebhook).toEqual([]);

      // Fire ended alert for a normal visible pane: both open-LAN webhook and open-LAN push still receive it.
      await push.onEnded("pane-visible", "local");
      await webhook.settled();
      expect(receivedPush).toContain("/push-open");
      expect(receivedWebhook.length).toBe(1);
    } finally {
      await srv.stop(true);
    }
  });

  it("retains owner-only privacy across onPaneEnded even when experimentalFapHandoff is OFF (Items 1 & 4)", async () => {
    const dir = tempDir();
    let collectorHandlers: collector.StatusCollectorHandlers | undefined;
    const collectSpy = spyOn(collector, "startStatusCollector").mockImplementation((h) => {
      collectorHandlers = h;
      return { ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), trackPane() {}, refresh() {}, stop() {} };
    });
    const privatePane = {
      pane_id: "pane-surviving-priv",
      workspace_id: "w1",
      tab_id: "t1",
      terminal_id: "pane-surviving-priv",
      cwd: "/tmp/priv-dir",
      terminal_title: "priv",
      agent: "claude",
      agent_status: "working",
      fap_owner_only: true as const,
    } as unknown as HerdrPane;
    const publicPane = {
      pane_id: "pane-pub",
      workspace_id: "w1",
      tab_id: "t1",
      terminal_id: "pane-pub",
      cwd: "/tmp/pub-dir",
      terminal_title: "pub",
      agent: "claude",
      agent_status: "idle",
    } as unknown as HerdrPane;
    let currentPanes: HerdrPane[] = [privatePane, publicPane];
    const snapSpy = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({
      agents: [], layouts: [], panes: currentPanes, protocol: 22, tabs: [], version: "test", workspaces: [],
    } as never));

    const receivedWebhook: Record<string, unknown>[] = [];
    const firstWebhook = Promise.withResolvers<Record<string, unknown>>();
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = await req.json() as Record<string, unknown>;
        receivedWebhook.push(body);
        firstWebhook.resolve(body);
        return new Response("ok", { status: 200 });
      },
    });

    const status = createStatusHub({
      options: {
        stateDir: dir,
        machines: false,
        pushLoopbackHttp: true,
        herdrIdentity: () => "herdr-off-item4",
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
      expect(status.fapHub).toBeUndefined();
      // Open-LAN webhook (owner === undefined) with ended alerts enabled.
      status.alertWebhook.save({ preset: "json", url: `http://127.0.0.1:${srv.port}/hook`, alerts: { ...DEFAULT_ALERTS, done: "always" } }, undefined, undefined);

      // Observe live baseline with both panes (experimentalFapHandoff is OFF).
      collectorHandlers?.onBaseline(currentPanes, new Set(), Date.now(), new Map(), []);
      expect(await status.paneAccess.isPrivatePane("pane-surviving-priv")).toBe(true);
      expect(await status.paneAccess.isPrivatePane("pane-pub")).toBe(false);

      // Close the private pane AND drop it from subsequent snapshots BEFORE push/webhook drains.
      currentPanes = [publicPane];
      collectorHandlers?.onPaneEnded("pane-surviving-priv");
      await status.push.onEnded("pane-surviving-priv");
      await status.push.settled();
      await status.alertWebhook.settled();

      // Private classification outlived close: open-LAN webhook received NOTHING for the exited private pane!
      expect(status.paneAccess.isKnownPrivatePane("pane-surviving-priv")).toBe(true);
      expect(await status.paneAccess.isPrivatePane("pane-surviving-priv")).toBe(true);
      expect(receivedWebhook).toEqual([]);

      // Closing the ordinary public pane still fires the exit webhook as expected.
      currentPanes = [];
      collectorHandlers?.onPaneEnded("pane-pub");
      const delivered = await firstWebhook.promise;
      await status.push.settled();
      await status.alertWebhook.settled();
      expect(receivedWebhook).toHaveLength(1);
      expect(delivered["kind"]).toBe("ended");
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
      await srv.stop(true);
    }
  });
});
