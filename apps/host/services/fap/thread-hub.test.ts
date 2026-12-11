import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Delivered, Hello, Json, JsonObject, Link, Result, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { type Bridge, createBridge, QUIET_MS, type Timer } from "./bridge.ts";
import { type ChildPipe, spawnLinkServe } from "./link-serve.ts";
import { LinkError } from "./pipe-link.ts";
import { createSession, type OwnedSocket } from "./session.ts";
import { createThreadHub, type FapThreadNotice } from "./thread-hub.ts";

const HELLO: Hello = {
  link: 1,
  ops: ["thread_create", "thread_list", "thread_read", "thread_send", "harnesses"],
  access: "operate",
  preset_ceiling: "auto",
};

interface FakeStream {
  readonly params: SubscribeParams;
  push(event: Delivered): void;
  end(): void;
  fail(error: Error): void;
  readonly closed: Promise<void>;
  isClosed(): boolean;
}

/** Deterministic in-memory Link for testing ThreadHub multiplexing and lifecycle. */
function fakeLink() {
  let helloCount = 0;
  let closed = false;
  const calls: { op: string; params: Json }[] = [];
  const streams: FakeStream[] = [];
  let streamWaiters: (() => void)[] = [];
  let nextCallResult: ((op: string, params: Json) => Result) | undefined;

  const link: Link = {
    async hello() {
      helloCount += 1;
      return HELLO;
    },
    async call(op, params) {
      calls.push({ op, params });
      if (nextCallResult !== undefined) return nextCallResult(op, params);
      if (op === "thread_read") {
        const obj = typeof params === "object" && params !== null && !Array.isArray(params) ? (params as JsonObject) : undefined;
        const thread = obj !== undefined && typeof obj["thread"] === "string" ? obj["thread"] : "t-1";
        return { kind: "ok", id: thread };
      }
      if (op === "thread_create") return { kind: "ok", thread: "t-created", prompt: { turn_id: "turn-1" } };
      if (op === "thread_send") {
        const obj = typeof params === "object" && params !== null && !Array.isArray(params) ? (params as JsonObject) : undefined;
        const thread = obj !== undefined && typeof obj["thread"] === "string" ? obj["thread"] : "t-1";
        return { kind: "ok", thread, turn_id: "turn-2" };
      }
      return { kind: "ok", op };
    },
    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      const queue: Delivered[] = [];
      let wake: (() => void) | undefined;
      let ended = false;
      let failure: Error | undefined;
      let isClosed = false;
      let markClosed: () => void = () => undefined;
      const closedPromise = new Promise<void>((resolve) => { markClosed = resolve; });

      const finish = () => {
        if (isClosed) return;
        isClosed = true;
        ended = true;
        wake?.();
        markClosed();
      };
      params.signal?.addEventListener("abort", finish, { once: true });

      const handle: FakeStream = {
        params,
        push(event) {
          queue.push(event);
          wake?.();
        },
        end() {
          ended = true;
          wake?.();
        },
        fail(error) {
          failure = error;
          ended = true;
          wake?.();
        },
        closed: closedPromise,
        isClosed: () => isClosed,
      };
      streams.push(handle);
      for (const resolve of streamWaiters.splice(0)) resolve();

      return {
        [Symbol.asyncIterator]: () => ({
          async next() {
            while (true) {
              if (queue.length > 0) return { done: false, value: queue.shift() as Delivered };
              if (failure !== undefined) {
                const err = failure;
                failure = undefined;
                finish();
                throw err;
              }
              if (ended || params.signal?.aborted) {
                finish();
                return { done: true, value: undefined };
              }
              await new Promise<void>((resolve) => { wake = resolve; });
              wake = undefined;
            }
          },
          async return() {
            finish();
            return { done: true, value: undefined };
          },
        }),
      };
    },
    async close() {
      closed = true;
    },
  };

  return {
    link,
    calls,
    streams,
    helloCount: () => helloCount,
    closed: () => closed,
    setCallHandler: (fn: (op: string, params: Json) => Result) => { nextCallResult = fn; },
    waitForStreams: (count: number) =>
      streams.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const check = () => {
              if (streams.length >= count) resolve();
              else streamWaiters.push(check);
            };
            streamWaiters.push(check);
          }),
  };
}

function manualTimer() {
  const timers = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  const timer: Timer = {
    set: (run, ms) => { next += 1; timers.set(next, { run, ms }); return next; },
    clear: (handle) => { timers.delete(handle as number); },
  };
  return {
    timer,
    waiting: (ms: number) => [...timers.values()].filter((entry) => entry.ms === ms).length,
    fire(ms: number) {
      for (const [handle, entry] of [...timers]) if (entry.ms === ms) { timers.delete(handle); entry.run(); }
    },
  };
}

const fakeServe = fileURLToPath(new URL("./link-serve.fake.ts", import.meta.url));
let dirs: string[] = [];
let bridges: Bridge[] = [];
let children: ChildPipe[] = [];
afterEach(async () => {
  await Promise.all(bridges.map((bridge) => bridge.close()));
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(children.map((child) => child.exited));
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  bridges = [];
  children = [];
});

describe("ThreadHub lazy active-only multiplexer", () => {
  it("never touches the upstream link at creation or on passive read calls", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);
    expect(upstream.helloCount()).toBe(0);
    expect(upstream.calls).toEqual([]);
    expect(upstream.streams).toHaveLength(0);
    expect(hub.activeCount()).toBe(0);

    expect(await hub.call("thread_list", {})).toEqual({ kind: "ok", op: "thread_list" });
    expect(await hub.call("harnesses", {})).toEqual({ kind: "ok", op: "harnesses" });
    expect(upstream.streams).toHaveLength(0);
    await hub.close();
    expect(upstream.closed()).toBe(true);
  });

  it("tracks active turns and requests lazily after thread_send and releases upstream on idle", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);
    const notices: FapThreadNotice[] = [];
    const unsub = hub.onNotice((notice) => notices.push(notice));

    expect(await hub.call("thread_send", { thread: "t1", message: "hello" })).toEqual({ kind: "ok", thread: "t1", turn_id: "turn-2" });
    await upstream.waitForStreams(1);
    expect(upstream.streams).toHaveLength(1);
    const stream = upstream.streams[0]!;
    expect(stream.params).toMatchObject({ thread: "t1", until_idle: true, vocabulary: 2, from_turn: "turn-2" });

    // A second thread_send while active reuses the single upstream subscription.
    expect(await hub.call("thread_send", { thread: "t1", message: "steer" })).toMatchObject({ kind: "ok" });
    expect(upstream.streams).toHaveLength(1);

    stream.push({ kind: "cursor", seq: 10 });
    stream.push({ kind: "turn_started", seq: 11, turn_id: "turn-2", at: "2026-01-01T00:00:00Z", model: "claude-sonnet" });
    stream.push({
      v: 2,
      kind: "request",
      seq: 12,
      turn_id: "turn-2",
      at: "2026-01-01T00:00:01Z",
      request_id: "req-1",
      request_kind: "approval",
      approval_kind: "command",
      title: "Run tests",
      description: "bun test",
      blocking: true,
    });
    stream.push({
      v: 2,
      kind: "request_resolved",
      seq: 13,
      turn_id: "turn-2",
      at: "2026-01-01T00:00:02Z",
      request_id: "req-1",
      outcome: "answered",
    });
    stream.push({ kind: "turn_ended", seq: 14, turn_id: "turn-2", at: "2026-01-01T00:00:03Z", status: "success", response: "Done" });
    stream.push({ kind: "idle" });

    await stream.closed;
    expect(stream.isClosed()).toBe(true);
    expect(hub.activeCount()).toBe(0);
    expect(hub.activeThreads()).toEqual([]);

    expect(notices).toEqual([
      { kind: "turn_started", thread: "t1", turnId: "turn-2", seq: 11, at: "2026-01-01T00:00:00Z", model: "claude-sonnet", replayed: false },
      { kind: "active_changed", activeCount: 1, activeThreads: ["t1"] },
      {
        kind: "request",
        thread: "t1",
        turnId: "turn-2",
        seq: 12,
        at: "2026-01-01T00:00:01Z",
        requestId: "req-1",
        requestKind: "approval",
        approvalKind: "command",
        title: "Run tests",
        description: "bun test",
        blocking: true,
        replayed: false,
      },
      {
        kind: "request_resolved",
        thread: "t1",
        turnId: "turn-2",
        seq: 13,
        at: "2026-01-01T00:00:02Z",
        requestId: "req-1",
        outcome: "answered",
        replayed: false,
      },
      { kind: "turn_ended", thread: "t1", turnId: "turn-2", seq: 14, at: "2026-01-01T00:00:03Z", status: "success", response: "Done", replayed: false },
      { kind: "active_changed", activeCount: 0, activeThreads: [] },
    ]);

    unsub();
    await hub.close();
  });

  it("opens at most one upstream subscription across multiple subscribers and supports v1 filtering and mid-stream joiners", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    const sub1 = hub.subscribe({ thread: "t-fan", vocabulary: 2, until_idle: true })[Symbol.asyncIterator]();
    const sub2 = hub.subscribe({ thread: "t-fan", vocabulary: 1, until_idle: true })[Symbol.asyncIterator]();
    await upstream.waitForStreams(1);
    expect(upstream.streams).toHaveLength(1);
    const stream = upstream.streams[0]!;
    expect(stream.params.until_idle).toBe(true);

    stream.push({ kind: "cursor", seq: 0 });
    stream.push({ kind: "turn_started", seq: 1, turn_id: "turn-a", at: "2026-01-01T00:00:00Z", model: "codex" });
    stream.push({ v: 2, kind: "message", seq: 2, turn_id: "turn-a", at: "2026-01-01T00:00:01Z", message_id: "m1", role: "assistant" });

    expect((await sub1.next()).value).toEqual({ kind: "cursor", seq: 0 });
    expect((await sub1.next()).value).toMatchObject({ kind: "turn_started", seq: 1 });
    expect((await sub1.next()).value).toMatchObject({ kind: "message", v: 2, seq: 2 });

    // A mid-stream joiner with replay gets buffered events without opening a second upstream stream.
    const sub3 = hub.subscribe({ thread: "t-fan", replay: true, vocabulary: 2, until_idle: true })[Symbol.asyncIterator]();
    expect(upstream.streams).toHaveLength(1);
    expect((await sub3.next()).value).toEqual({ kind: "cursor", seq: 0 });
    expect((await sub3.next()).value).toMatchObject({ kind: "turn_started", seq: 1 });
    expect((await sub3.next()).value).toMatchObject({ kind: "message", seq: 2 });

    // Live joiner with until_idle: true gets a cursor at lastSeq and then subsequent events until idle.
    const sub4 = hub.subscribe({ thread: "t-fan", vocabulary: 2, until_idle: true })[Symbol.asyncIterator]();
    expect((await sub4.next()).value).toEqual({ kind: "cursor", seq: 2 });

    stream.push({ kind: "turn_ended", seq: 3, turn_id: "turn-a", at: "2026-01-01T00:00:02Z", status: "success", response: "ok" });
    stream.push({ kind: "idle" });

    // sub2 requested vocabulary 1, so it skipped the v:2 message line.
    const sub2Events: Delivered[] = [];
    for (let i = 0; i < 4; i += 1) {
      const next = await sub2.next();
      if (!next.done) sub2Events.push(next.value);
    }
    expect(sub2Events.map((e) => e.kind)).toEqual(["cursor", "turn_started", "turn_ended", "idle"]);
    expect((await sub2.next()).done).toBe(true);

    expect((await sub4.next()).value).toMatchObject({ kind: "turn_ended", seq: 3 });
    expect((await sub4.next()).value).toEqual({ kind: "idle" });
    expect((await sub4.next()).done).toBe(true);
    await stream.closed;
    await hub.close();
  });

  it("releases upstream immediately when the last idle subscriber cancels, but keeps observing an active turn until idle", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    // Case 1: client subscribes to an idle thread and cancels before any turn starts -> upstream closes at once.
    const idleIt = hub.subscribe({ thread: "t-idle" })[Symbol.asyncIterator]();
    await upstream.waitForStreams(1);
    const idleStream = upstream.streams[0]!;
    idleStream.push({ kind: "cursor", seq: 0 });
    expect((await idleIt.next()).value).toEqual({ kind: "cursor", seq: 0 });
    await idleIt.return?.();
    await idleStream.closed;
    expect(idleStream.isClosed()).toBe(true);

    // Case 2: thread is mid-turn and client cancels -> hub keeps upstream until idle so host notices still arrive.
    const notices: FapThreadNotice[] = [];
    hub.onNotice((notice) => notices.push(notice));
    const activeIt = hub.subscribe({ thread: "t-busy" })[Symbol.asyncIterator]();
    await upstream.waitForStreams(2);
    const busyStream = upstream.streams[1]!;
    busyStream.push({ kind: "cursor", seq: 0 });
    busyStream.push({ kind: "turn_started", seq: 1, turn_id: "turn-b", at: "2026-01-01T00:00:00Z", model: "codex" });
    expect((await activeIt.next()).value).toEqual({ kind: "cursor", seq: 0 });
    expect((await activeIt.next()).value).toMatchObject({ kind: "turn_started" });
    expect(hub.activeCount()).toBe(1);

    await activeIt.return?.();
    expect(busyStream.isClosed()).toBe(false);

    busyStream.push({ kind: "turn_ended", seq: 2, turn_id: "turn-b", at: "2026-01-01T00:00:01Z", status: "success", response: "done" });
    busyStream.push({ kind: "idle" });
    await busyStream.closed;
    expect(hub.activeCount()).toBe(0);
    expect(notices.map((n) => n.kind)).toEqual(["turn_started", "active_changed", "turn_ended", "active_changed"]);
    await hub.close();
  });

  it("lets Bridge arm QUIET_MS and retire link serve cleanly after until_idle ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fap-hub-bridge-"));
    dirs.push(dir);
    const clock = manualTimer();
    const bridge = createBridge({
      command: () => ({ argv: [process.execPath, fakeServe] }),
      spawn: (argv) => {
        const child = spawnLinkServe(argv, {
          env: { ...process.env, FAKE_RECORD: join(dir, "record.ndjson"), FAKE_STATE: join(dir, "starts") },
          cwd: dir,
        });
        if (!("reason" in child)) children.push(child);
        return child;
      },
      timer: clock.timer,
      pipe: { callMs: 30_000, helloMs: 30_000 },
    });
    bridges.push(bridge);

    const hub = createThreadHub(bridge);
    expect(children).toHaveLength(0);

    const seen: Delivered[] = [];
    for await (const event of hub.subscribe({ thread: "00000000-0000-7000-8000-0000000000c1", replay: true, until_idle: true })) {
      seen.push(event);
    }
    expect(seen.map((event) => event.kind)).toEqual(["cursor", "turn_started", "assistant", "turn_ended"]);
    expect(hub.activeCount()).toBe(0);
    expect(clock.waiting(QUIET_MS)).toBe(1);
    clock.fire(QUIET_MS);
    expect(await children[0]?.exited).toBe(0);
  });

  it("enforces takeover write-locks via hub.call and auto-wired createSession(hub)", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    hub.lockThreadForPane("t1", "pane-A");
    hub.lockThreadForPane("t2", "pane-A");
    hub.lockThreadForPane("t3", "pane-B");
    expect(hub.lockedPaneOf("t1")).toBe("pane-A");
    expect(hub.isWriteLocked("t1")).toBe(true);
    expect(hub.threadActivity("t1")).toEqual({
      thread: "t1",
      active: false,
      pendingRequestIds: [],
      lockedPaneId: "pane-A",
      handoffPaneId: "pane-A",
      handoffMode: "takeover",
    });

    // Direct hub.call resolves canonical ID via fresh thread_read, then refuses mutating ops with writes_held without sending thread_send.
    expect(await hub.call("thread_send", { thread: "t1", message: "blocked" })).toMatchObject({
      kind: "error",
      error: { code: "writes_held", details: { reason: "handed_off_to_pane", pane_id: "pane-A" } },
    });
    expect(upstream.calls.map((c) => c.op)).toEqual(["thread_read"]);

    // createSession(hub) automatically respects hub's write-lock without extra wiring.
    const frames: Record<string, unknown>[] = [];
    const waiters: ((frame: Record<string, unknown>) => void)[] = [];
    const socket: OwnedSocket = {
      send(raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) waiter(parsed); else frames.push(parsed);
        return raw.length;
      },
      getBufferedAmount: () => 0,
      close() {},
    };
    const next = () => frames.length > 0 ? Promise.resolve(frames.shift()!) : new Promise<Record<string, unknown>>((r) => waiters.push(r));
    const session = createSession(hub);
    session.bind(socket);
    session.message(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }));
    await next();
    session.message(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t1", message: "hi" } } }));
    expect(await next()).toMatchObject({
      id: 2,
      result: { kind: "error", error: { code: "writes_held", details: { reason: "handed_off_to_pane", pane_id: "pane-A" } } },
    });

    expect(hub.unlockByPane("pane-A").sort()).toEqual(["t1", "t2"]);
    expect(hub.lockedPaneOf("t1")).toBeUndefined();
    expect(hub.lockedPaneOf("t3")).toBe("pane-B");
    expect(hub.unlockThread("t3")).toBe(true);
    expect(hub.unlockThread("t3")).toBe(false);

    expect(await hub.call("thread_send", { thread: "t1", message: "now ok" })).toMatchObject({ kind: "ok" });
    await hub.close();
  });

  it("unlockMatching releases only an exact (thread, paneId) pair and leaves mismatched locks intact", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    // Neither locked -> not_found.
    expect(hub.unlockMatching("t1", "pane-A")).toBe("not_found");

    // Lock t1 to pane-A, release, then re-lock t1 to pane-B; stale release for pane-A must mismatch without unlocking pane-B.
    hub.lockThreadForPane("t1", "pane-A");
    expect(hub.unlockMatching("t1", "pane-A")).toBe("released");
    expect(hub.lockedPaneOf("t1")).toBeUndefined();

    hub.lockThreadForPane("t1", "pane-B");
    hub.lockThreadForPane("t2", "pane-C");
    expect(hub.unlockMatching("t1", "pane-A")).toBe("mismatch");
    expect(hub.lockedPaneOf("t1")).toBe("pane-B");

    // Cross-paired thread + paneId must mismatch without releasing either lock.
    expect(hub.unlockMatching("t1", "pane-C")).toBe("mismatch");
    expect(hub.lockedPaneOf("t1")).toBe("pane-B");
    expect(hub.lockedPaneOf("t2")).toBe("pane-C");

    // Unlocked thread paired with a pane holding another thread must mismatch without releasing the other thread.
    expect(hub.unlockMatching("t-unlocked", "pane-B")).toBe("mismatch");
    expect(hub.lockedPaneOf("t1")).toBe("pane-B");

    // Exact match unlocks t1 and leaves t2 intact; a repeat call returns not_found.
    expect(hub.unlockMatching("t1", "pane-B")).toBe("released");
    expect(hub.lockedPaneOf("t1")).toBeUndefined();
    expect(hub.lockedPaneOf("t2")).toBe("pane-C");
    expect(hub.unlockMatching("t1", "pane-B")).toBe("not_found");

    await hub.close();
  });

  it("annotates ok thread_read results with handed_off_to_pane while locked and omits it once unlocked", async () => {
    const upstream = fakeLink();
    upstream.setCallHandler((op, params): Result => {
      if (op === "thread_read") {
        const obj = typeof params === "object" && params !== null && !Array.isArray(params) ? (params as JsonObject) : undefined;
        const thread = obj !== undefined ? obj["thread"] : undefined;
        return { kind: "ok", thread: typeof thread === "string" ? thread : "unknown", messages: [] };
      }
      return { kind: "ok", op };
    });
    const hub = createThreadHub(upstream.link);

    // Unlocked thread_read does not include handed_off_to_pane.
    const beforeLock = await hub.call("thread_read", { thread: "t-lock" });
    expect(beforeLock).toEqual({ kind: "ok", thread: "t-lock", messages: [] });
    expect("handed_off_to_pane" in beforeLock).toBe(false);

    // Locked thread_read attaches handed_off_to_pane with the owning pane id.
    hub.lockThreadForPane("t-lock", "pane-takeover");
    expect(await hub.call("thread_read", { thread: "t-lock", limit: 1 })).toEqual({
      kind: "ok",
      thread: "t-lock",
      messages: [],
      handed_off_to_pane: "pane-takeover",
    });

    // Upstream errors on thread_read are returned unmodified.
    upstream.setCallHandler(() => ({
      kind: "error",
      error: { code: "not_found", message: "missing" },
    }));
    expect(await hub.call("thread_read", { thread: "t-lock" })).toEqual({
      kind: "error",
      error: { code: "not_found", message: "missing" },
    });

    // After unlocking, ok thread_read omits handed_off_to_pane again.
    upstream.setCallHandler(() => ({ kind: "ok", thread: "t-lock", messages: [] }));
    hub.unlockThread("t-lock");
    const afterUnlock = await hub.call("thread_read", { thread: "t-lock" });
    expect(afterUnlock).toEqual({ kind: "ok", thread: "t-lock", messages: [] });
    expect("handed_off_to_pane" in afterUnlock).toBe(false);

    await hub.close();
  });

  it("propagates upstream stream errors to attached subscribers and clears active state", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);
    const it1 = hub.subscribe({ thread: "t-err" })[Symbol.asyncIterator]();
    const it2 = hub.subscribe({ thread: "t-err" })[Symbol.asyncIterator]();
    await upstream.waitForStreams(1);
    const stream = upstream.streams[0]!;
    stream.push({ kind: "turn_started", seq: 1, turn_id: "turn-e", at: "2026-01-01T00:00:00Z", model: "codex" });
    expect((await it1.next()).value).toMatchObject({ kind: "turn_started" });
    expect((await it2.next()).value).toMatchObject({ kind: "turn_started" });
    expect(hub.activeCount()).toBe(1);

    const boom = new LinkError({ code: "device_unavailable", message: "lost", details: { reason: "link_lost" } });
    stream.fail(boom);

    await expect(it1.next()).rejects.toThrow("lost");
    await expect(it2.next()).rejects.toThrow("lost");
    await stream.closed;
    expect(hub.activeCount()).toBe(0);
    await hub.close();
  });

  it("keeps until_idle: false subscribers open across idle and delivers subsequent turns after thread_send", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    const liveIt = hub.subscribe({ thread: "t-live", until_idle: false, replay: true })[Symbol.asyncIterator]();
    await upstream.waitForStreams(1);
    const stream = upstream.streams[0]!;
    expect(stream.params).toMatchObject({ thread: "t-live", until_idle: false, vocabulary: 2, replay: true });

    // Co-attached until_idle: true subscriber ends on idle while the live subscriber stays open.
    const onceIt = hub.subscribe({ thread: "t-live", until_idle: true })[Symbol.asyncIterator]();
    expect(upstream.streams).toHaveLength(1);

    stream.push({ kind: "cursor", seq: 4 });
    stream.push({ kind: "idle" });

    expect((await liveIt.next()).value).toEqual({ kind: "cursor", seq: 4 });
    expect((await liveIt.next()).value).toEqual({ kind: "idle" });

    expect((await onceIt.next()).value).toEqual({ kind: "cursor", seq: 4 });
    expect((await onceIt.next()).value).toEqual({ kind: "idle" });
    expect((await onceIt.next()).done).toBe(true);
    expect(stream.isClosed()).toBe(false);

    // Subsequent thread_send reuses the open upstream and delivers the new turn to the live subscriber.
    expect(await hub.call("thread_send", { thread: "t-live", message: "next turn" })).toEqual({
      kind: "ok",
      thread: "t-live",
      turn_id: "turn-2",
    });
    expect(upstream.streams).toHaveLength(1);

    stream.push({ kind: "turn_started", seq: 5, turn_id: "turn-2", at: "2026-01-01T00:00:05Z", model: "codex" });
    stream.push({ kind: "assistant", seq: 6, turn_id: "turn-2", at: "2026-01-01T00:00:06Z", text: "answer" });
    stream.push({ kind: "turn_ended", seq: 7, turn_id: "turn-2", at: "2026-01-01T00:00:07Z", status: "success", response: "answer" });

    expect((await liveIt.next()).value).toMatchObject({ kind: "turn_started", seq: 5, turn_id: "turn-2" });
    expect((await liveIt.next()).value).toMatchObject({ kind: "assistant", seq: 6, text: "answer" });
    expect((await liveIt.next()).value).toMatchObject({ kind: "turn_ended", seq: 7, status: "success" });

    // Closing the last live subscriber on an idle thread tears down upstream immediately (even without a second idle event).
    await liveIt.return?.();
    await stream.closed;
    expect(stream.isClosed()).toBe(true);
    await hub.close();
  });

  it("ends until_idle: true subscribers on idle and releases upstream when no live subscriber exists", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    const sub = hub.subscribe({ thread: "t-once", until_idle: true })[Symbol.asyncIterator]();
    await upstream.waitForStreams(1);
    const stream = upstream.streams[0]!;
    expect(stream.params.until_idle).toBe(true);

    stream.push({ kind: "cursor", seq: 1 });
    stream.push({ kind: "idle" });

    expect((await sub.next()).value).toEqual({ kind: "cursor", seq: 1 });
    expect((await sub.next()).value).toEqual({ kind: "idle" });
    expect((await sub.next()).done).toBe(true);
    await stream.closed;
    expect(stream.isClosed()).toBe(true);
    await hub.close();
  });

  it("seamlessly upgrades a host-tracked until_idle: true stream when a live subscriber joins before idle", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);

    expect(await hub.call("thread_send", { thread: "t-upgrade", message: "first" })).toMatchObject({ kind: "ok" });
    await upstream.waitForStreams(1);
    const first = upstream.streams[0]!;
    expect(first.params.until_idle).toBe(true);

    let markStarted: () => void = () => undefined;
    const turnStarted = new Promise<void>((resolve) => { markStarted = resolve; });
    const unsub = hub.onNotice((notice) => {
      if (notice.kind === "turn_started" && notice.thread === "t-upgrade") markStarted();
    });

    first.push({ kind: "cursor", seq: 10 });
    first.push({ kind: "turn_started", seq: 11, turn_id: "turn-2", at: "2026-01-01T00:00:00Z", model: "codex" });
    await turnStarted;
    unsub();

    // Live subscriber joins mid-turn while upstream was opened with until_idle: true.
    const liveAbort = new AbortController();
    const liveIt = hub.subscribe({ thread: "t-upgrade", until_idle: false, signal: liveAbort.signal })[Symbol.asyncIterator]();
    expect((await liveIt.next()).value).toEqual({ kind: "cursor", seq: 11 });

    first.push({ kind: "turn_ended", seq: 12, turn_id: "turn-2", at: "2026-01-01T00:00:01Z", status: "success", response: "first done" });
    first.push({ kind: "idle" });

    expect((await liveIt.next()).value).toMatchObject({ kind: "turn_ended", seq: 12 });
    expect((await liveIt.next()).value).toEqual({ kind: "idle" });

    // First upstream closes and ThreadHub seamlessly opens a live until_idle: false upstream resuming from seq 13.
    await first.closed;
    await upstream.waitForStreams(2);
    const second = upstream.streams[1]!;
    expect(second.params).toMatchObject({ thread: "t-upgrade", until_idle: false, from_seq: 13 });

    // Initial cursor on the reopened upstream is suppressed so the live subscriber sees the next turn cleanly.
    second.push({ kind: "cursor", seq: 12 });
    second.push({ kind: "turn_started", seq: 13, turn_id: "turn-3", at: "2026-01-01T00:00:02Z", model: "codex" });
    second.push({ kind: "turn_ended", seq: 14, turn_id: "turn-3", at: "2026-01-01T00:00:03Z", status: "success", response: "second done" });

    expect((await liveIt.next()).value).toMatchObject({ kind: "turn_started", seq: 13, turn_id: "turn-3" });
    expect((await liveIt.next()).value).toMatchObject({ kind: "turn_ended", seq: 14, turn_id: "turn-3" });

    // Aborting the last live subscriber on an idle thread tears down upstream immediately.
    liveAbort.abort();
    expect((await liveIt.next()).done).toBe(true);
    await second.closed;
    expect(second.isClosed()).toBe(true);
    await hub.close();
  });

  it("resolves canonical thread ID fresh on every write, blocks aliases, and rewrites outbound params to the canonical UUID (A1-5)", async () => {
    const upstream = fakeLink();
    const canonical1 = "00000000-0000-7000-8000-00000000aa01";
    const canonical2 = "00000000-0000-7000-8000-00000000aa02";
    let aliasTarget = canonical1;
    const wrappedLink: Link = {
      hello: () => upstream.link.hello(),
      subscribe: (params) => upstream.link.subscribe(params),
      close: () => upstream.link.close(),
      async call(op, params, limits) {
        if (op === "thread_read") {
          const selector = (params as Record<string, unknown>)["thread"];
          if (selector === canonical1 || selector === "00000000-0000-7000") {
            return { kind: "ok", thread: { thread: canonical1, name: "my-alias", harness: "claude", session_id: "s1", cwd: "/tmp" } };
          }
          if (selector === "my-alias") {
            return { kind: "ok", thread: { thread: aliasTarget, name: "my-alias", harness: "claude", session_id: "s1", cwd: "/tmp" } };
          }
        }
        return upstream.link.call(op, params, limits);
      },
    };

    const hub = createThreadHub(wrappedLink);
    hub.lockThreadForPane(canonical1, "pane-canonical");

    // Mutating ops using a name or prefix alias resolve fresh to canonical1 and fail with writes_held.
    const byName = await hub.call("thread_send", { thread: "my-alias", message: "sneak" });
    expect(byName).toMatchObject({ kind: "error", error: { code: "writes_held", details: { pane_id: "pane-canonical" } } });

    const byPrefix = await hub.call("thread_rename", { thread: "00000000-0000-7000", name: "other" });
    expect(byPrefix).toMatchObject({ kind: "error", error: { code: "writes_held", details: { pane_id: "pane-canonical" } } });

    // If the alias is reassigned to canonical2 (unlocked), fresh resolution succeeds AND rewrites outbound params to canonical2.
    aliasTarget = canonical2;
    const allowed = await hub.call("thread_send", { thread: "my-alias", message: "to-new-target" });
    expect(allowed).toMatchObject({ kind: "ok", thread: canonical2 });
    const sent = upstream.calls.find((c) => c.op === "thread_send");
    expect(sent?.params).toEqual({ thread: canonical2, message: "to-new-target" });

    // Releasing by canonical UUID unlocks cleanly.
    expect(hub.unlockMatching(canonical1, "pane-canonical")).toBe("released");
    expect(hub.isWriteLocked(canonical1)).toBe(false);
    await hub.close();
  });

  it("enforces fail-closed baseline, co-attach ownership, core-lifetime/thread-scoped locks & tombstones, and corrupt lock store refusal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-thread-hub-locks-"));
    try {
      const lockStatePath = join(dir, "fap-handoff-locks.json");
      const upstream1 = fakeLink();
      const hub1 = createThreadHub(upstream1.link, { lockStatePath, herdrIdentity: () => "core-1" });

      // Before initial baseline completes, writes and handoffs are refused fail-closed.
      expect(hub1.isBaselineReady()).toBe(false);
      expect(await hub1.call("thread_send", { thread: "thr-atomic", message: "early" })).toMatchObject({
        kind: "error",
        error: { code: "device_unavailable", details: { reason: "baseline_not_ready" } },
      });
      expect(hub1.reserveTakeover("thr-atomic")).toEqual({ ok: false, reason: "baseline_not_ready" });

      // Initial baseline opens operations.
      hub1.reconcileLivePanes([], new Set(), "core-1");
      expect(hub1.isBaselineReady()).toBe(true);

      // Co-attach holds ownership: blocks concurrent takeover, allows web FAP writes.
      const coRes = hub1.reserveHandoff("thr-co", "co-attach");
      expect(coRes.ok).toBe(true);
      if (!coRes.ok) throw new Error("expected co-attach reservation");
      expect(hub1.bindHandoffPane("thr-co", coRes.generation, "hc-pane-co")).toBe(true);
      expect(hub1.reserveTakeover("thr-co")).toEqual({ ok: false, paneId: "hc-pane-co", mode: "co-attach" });
      expect(hub1.isWriteLocked("thr-co")).toBe(false);
      expect(await hub1.call("thread_send", { thread: "thr-co", message: "shared ok" })).toMatchObject({ kind: "ok" });
      expect(hub1.unlockMatching("thr-co", "hc-pane-co")).toBe("released");

      // Atomic takeover reservation blocks concurrent reserveTakeover, co-attach, and web writes immediately.
      const res1 = hub1.reserveTakeover("thr-atomic");
      expect(res1.ok).toBe(true);
      if (!res1.ok) throw new Error("expected reservation");
      expect(hub1.reserveTakeover("thr-atomic")).toEqual({ ok: false, pending: true, mode: "takeover" });
      expect(hub1.reserveHandoff("thr-atomic", "co-attach")).toEqual({ ok: false, pending: true, mode: "takeover" });
      expect(hub1.isWriteLocked("thr-atomic")).toBe(true);
      expect(await hub1.call("thread_send", { thread: "thr-atomic", message: "blocked" })).toMatchObject({
        kind: "error",
        error: { code: "writes_held", details: { reason: "handed_off_to_pane", pending: true } },
      });

      // Reserved interrupt bypasses caller's own reservation.
      expect(await hub1.interruptReservedTakeover("thr-atomic", res1.generation)).toMatchObject({ kind: "ok" });

      // Binding persists atomically with mode 0600.
      expect(hub1.bindTakeoverPane("thr-atomic", res1.generation, "hc-pane-7")).toBe(true);
      expect(statSync(lockStatePath).mode & 0o777).toBe(0o600);
      await hub1.close();

      // Simulated Ovis restart on same core-1: before baseline refuses writes; after baseline blocks thr-atomic.
      const upstream2 = fakeLink();
      const hub2 = createThreadHub(upstream2.link, { lockStatePath, herdrIdentity: () => "core-1" });
      expect(hub2.lockedPaneOf("thr-atomic")).toBe("hc-pane-7");
      expect(await hub2.call("thread_send", { thread: "thr-atomic", message: "before baseline" })).toMatchObject({
        kind: "error",
        error: { code: "device_unavailable", details: { reason: "baseline_not_ready" } },
      });
      hub2.reconcileLivePanes([{ pane_id: "hc-pane-7", fap_thread: "thr-atomic", fap_handoff_mode: "takeover" }], new Set(), "core-1");
      expect(await hub2.call("thread_send", { thread: "thr-atomic", message: "after baseline" })).toMatchObject({
        kind: "error",
        error: { code: "writes_held", details: { pane_id: "hc-pane-7" } },
      });

      // Stale release returns mismatch without clearing the persisted lock.
      expect(hub2.unlockMatching("thr-atomic", "hc-pane-old")).toBe("mismatch");
      expect(hub2.lockedPaneOf("thr-atomic")).toBe("hc-pane-7");

      // Explicit release persists a scoped tombstone (core-1, thr-atomic, hc-pane-7).
      expect(hub2.unlockMatching("thr-atomic", "hc-pane-7")).toBe("released");
      await hub2.close();

      // Same core-1 restart: tombstone suppresses (core-1, thr-atomic, hc-pane-7) but NOT a different thread on hc-pane-7!
      const upstream3 = fakeLink();
      const hub3 = createThreadHub(upstream3.link, { lockStatePath, herdrIdentity: () => "core-1" });
      const reconciled = hub3.reconcileLivePanes([
        { pane_id: "hc-pane-7", fap_thread: "thr-atomic", fap_handoff_mode: "takeover" },
        { pane_id: "hc-pane-8", fap_thread: "thr-recovered", fap_handoff_mode: "takeover" },
      ], new Set(), "core-1");
      expect(reconciled.recovered).toEqual(["thr-recovered"]);
      expect(hub3.isWriteLocked("thr-atomic")).toBe(false);
      expect(hub3.lockedPaneOf("thr-recovered")).toBe("hc-pane-8");

      // Different core identity (core-2) reusing hc-pane-7 is NOT misled by core-1's tombstone or old lock.
      const reconciledCore2 = hub3.reconcileLivePanes([
        { pane_id: "hc-pane-7", fap_thread: "thr-atomic", fap_handoff_mode: "takeover" },
      ], new Set(), "core-2");
      expect(reconciledCore2.unlocked).toEqual(["thr-recovered"]);
      expect(reconciledCore2.recovered).toEqual(["thr-atomic"]);
      expect(hub3.lockedPaneOf("thr-atomic")).toBe("hc-pane-7");
      await hub3.close();

      // Corrupt lock file refuses writes/handoffs/releases fail-closed and NEVER overwrites the corrupt file.
      const { writeFileSync, readFileSync } = await import("node:fs");
      const corruptBytes = "{ not valid json !!!";
      writeFileSync(lockStatePath, corruptBytes, "utf8");
      const upstream4 = fakeLink();
      const hub4 = createThreadHub(upstream4.link, { lockStatePath, herdrIdentity: () => "core-2" });
      expect(hub4.isLockStoreCorrupt()).toBe(true);
      expect(await hub4.call("thread_send", { thread: "thr-any", message: "blocked" })).toMatchObject({
        kind: "error",
        error: { code: "device_unavailable", details: { reason: "lock_store_corrupt" } },
      });
      expect(hub4.reserveTakeover("thr-any")).toEqual({ ok: false, reason: "lock_store_corrupt" });
      expect(hub4.unlockMatching("thr-any", "p-1")).toBe("lock_store_corrupt");
      hub4.reconcileLivePanes([], new Set(), "core-2");
      expect(readFileSync(lockStatePath, "utf8")).toBe(corruptBytes);
      await hub4.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks cold and resumed (from_seq / from_turn) replay notices before replay_complete as replayed: true and subsequent live events as replayed: false (A1-6)", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link);
    const notices: Array<{ kind: string; thread?: string; seq?: number; replayed?: boolean }> = [];
    hub.onNotice((n) => {
      if (n.kind === "active_changed") notices.push({ kind: n.kind });
      else notices.push({ kind: n.kind, thread: n.thread, seq: n.seq, replayed: n.replayed });
    });

    // 1. Cold replay: replay: true.
    const sub = hub.subscribe({ thread: "t-replay", replay: true, until_idle: false })[Symbol.asyncIterator]();
    await upstream.waitForStreams(1);
    const stream = upstream.streams[0]!;

    stream.push({ kind: "cursor", seq: 2 });
    stream.push({ kind: "turn_started", seq: 1, turn_id: "turn-1", at: "2026-12-10T00:00:00Z", model: "claude" });
    stream.push({ kind: "turn_ended", seq: 2, turn_id: "turn-1", at: "2026-12-10T00:00:01Z", status: "error", response: "", error: "old" });
    stream.push({ v: 2, kind: "replay_complete", seq: 2, turn_id: "turn-1", at: "2026-12-10T00:00:02Z" } as unknown as Delivered);
    stream.push({ kind: "turn_started", seq: 3, turn_id: "turn-2", at: "2026-12-11T00:00:00Z", model: "claude" });
    stream.push({ kind: "turn_ended", seq: 4, turn_id: "turn-2", at: "2026-12-11T00:00:01Z", status: "error", response: "", error: "live" });

    for (let i = 0; i < 6; i++) await sub.next();

    expect(notices.filter((n) => n.thread === "t-replay")).toEqual([
      { kind: "turn_started", thread: "t-replay", seq: 1, replayed: true },
      { kind: "turn_ended", thread: "t-replay", seq: 2, replayed: true },
      { kind: "turn_started", thread: "t-replay", seq: 3, replayed: false },
      { kind: "turn_ended", thread: "t-replay", seq: 4, replayed: false },
    ]);
    await sub.return?.();

    // 2. Resumed subscription with from_seq > 0 (even when seq > cursorSeq before replay_complete!).
    const subSeq = hub.subscribe({ thread: "t-resume-seq", from_seq: 5, until_idle: false })[Symbol.asyncIterator]();
    await upstream.waitForStreams(2);
    const seqStream = upstream.streams[1]!;
    seqStream.push({ kind: "cursor", seq: 4 });
    seqStream.push({ kind: "turn_ended", seq: 6, turn_id: "turn-old", at: "2026-12-10T00:00:01Z", status: "error", response: "", error: "replayed failure" });
    seqStream.push({ v: 2, kind: "replay_complete", seq: 6, turn_id: "turn-old", at: "2026-12-10T00:00:02Z" } as unknown as Delivered);
    seqStream.push({ kind: "turn_ended", seq: 7, turn_id: "turn-new", at: "2026-12-11T00:00:01Z", status: "error", response: "", error: "live failure" });
    for (let i = 0; i < 4; i++) await subSeq.next();
    expect(notices.filter((n) => n.thread === "t-resume-seq")).toEqual([
      { kind: "turn_ended", thread: "t-resume-seq", seq: 6, replayed: true },
      { kind: "turn_ended", thread: "t-resume-seq", seq: 7, replayed: false },
    ]);
    await subSeq.return?.();

    // 3. Resumed subscription with from_turn before replay_complete.
    const subTurn = hub.subscribe({ thread: "t-resume-turn", from_turn: "turn-old", until_idle: false })[Symbol.asyncIterator]();
    await upstream.waitForStreams(3);
    const turnStream = upstream.streams[2]!;
    turnStream.push({ kind: "cursor", seq: 1 });
    turnStream.push({ kind: "turn_ended", seq: 9, turn_id: "turn-old", at: "2026-12-10T00:00:01Z", status: "error", response: "", error: "replayed failure" });
    turnStream.push({ v: 2, kind: "replay_complete", seq: 9, turn_id: "turn-old", at: "2026-12-10T00:00:02Z" } as unknown as Delivered);
    turnStream.push({ kind: "turn_ended", seq: 10, turn_id: "turn-new", at: "2026-12-11T00:00:01Z", status: "error", response: "", error: "live failure" });
    for (let i = 0; i < 4; i++) await subTurn.next();
    expect(notices.filter((n) => n.thread === "t-resume-turn")).toEqual([
      { kind: "turn_ended", thread: "t-resume-turn", seq: 9, replayed: true },
      { kind: "turn_ended", thread: "t-resume-turn", seq: 10, replayed: false },
    ]);
    await subTurn.return?.();
    await hub.close();
  });

  it("refuses mutable-selector fallback when thread_read omits id and forwards caller scope (Item 7)", async () => {
    const readParamsSeen: Array<Record<string, unknown>> = [];
    let returnId = false;
    const link: Link = {
      async hello() {
        return { link: 1, ops: ["thread_read", "thread_send"], access: "operate", preset_ceiling: "auto" };
      },
      async call(op, params): Promise<Result> {
        const obj = params as Record<string, unknown>;
        if (op === "thread_read") {
          readParamsSeen.push(obj);
          if (!returnId) return { kind: "ok", status: "idle" };
          return { kind: "ok", thread: { id: "uuid-canonical-7", status: "idle" } };
        }
        return { kind: "ok", thread: obj["thread"] as string, turn_id: "turn-1" };
      },
      subscribe(): AsyncIterable<Delivered> {
        return { async *[Symbol.asyncIterator]() { yield { kind: "cursor", seq: 0 }; yield { kind: "idle" }; } };
      },
      async close() {},
    };

    const hub = createThreadHub(link);
    try {
      // Missing authoritative id -> refuses fail-closed instead of falling back to mutable selector "my-alias"!
      const refused = await hub.call("thread_send", {
        thread: "my-alias",
        cwd: "/repo/a",
        harness: "codex",
        all_scope: true,
        prompt: "hi",
      });
      expect(refused).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { reason: "canonical_id_missing" } } });
      expect(readParamsSeen[0]).toEqual({ thread: "my-alias", cwd: "/repo/a", harness: "codex", all_scope: true });

      // Once thread_read returns an authoritative id, scope is forwarded and canonical id is used.
      returnId = true;
      const ok = await hub.call("thread_send", {
        thread: "my-alias",
        cwd: "/repo/a",
        harness: "codex",
        all_scope: true,
        prompt: "hi",
      });
      expect(ok).toMatchObject({ kind: "ok", thread: "uuid-canonical-7" });
    } finally {
      await hub.close();
    }
  });

  it("enforces strict thread+mode recovery, real core identity (no 'default'), snapshot-vs-bind epoch guard, and thread_create behind baseline (Item 8)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-hub-item8-"));
    const lockStatePath = join(dir, "fap-handoff-locks.json");
    try {
      // 1. Missing/empty herdrIdentity fails closed (never maps to "default") and gates thread_create behind baseline.
      let coreId: string | null = null;
      const upstream1 = fakeLink();
      const hub1 = createThreadHub(upstream1.link, { lockStatePath, herdrIdentity: () => coreId });
      expect(hub1.isBaselineReady()).toBe(false);
      expect(await hub1.call("thread_create", { harness: "claude", prompt: "hi" })).toMatchObject({
        kind: "error",
        error: { code: "device_unavailable", details: { reason: "baseline_not_ready" } },
      });
      // Reconcile with null identity does NOT mark baseline ready or map to "default".
      hub1.reconcileLivePanes([], new Set(), null);
      expect(hub1.isBaselineReady()).toBe(false);
      expect(hub1.reserveHandoff("thr-1", "takeover")).toMatchObject({ ok: false, reason: "baseline_not_ready" });

      // Once a real core identity is available, baseline succeeds and thread_create is allowed.
      coreId = "core-real-1";
      hub1.reconcileLivePanes([], new Set(), coreId);
      expect(hub1.isBaselineReady()).toBe(true);
      expect(await hub1.call("thread_create", { harness: "claude", prompt: "hi" })).toMatchObject({ kind: "ok" });

      // If core identity later drops to null, writes/handoffs fail closed with core_identity_unavailable.
      coreId = null;
      expect(await hub1.call("thread_create", { harness: "claude", prompt: "hi" })).toMatchObject({
        kind: "error",
        error: { code: "device_unavailable", details: { reason: "core_identity_unavailable" } },
      });
      expect(hub1.reserveHandoff("thr-1", "takeover")).toMatchObject({ ok: false, reason: "core_identity_unavailable" });

      // 2. Snapshot-vs-bind epoch guard: a snapshot started BEFORE bindHandoffPane must NEVER drop the newer lock.
      coreId = "core-real-1";
      const snapshotStartEpoch = hub1.currentBindEpoch();
      const res = hub1.reserveHandoff("thr-epoch", "takeover");
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error("expected reserve ok");
      expect(hub1.bindHandoffPane("thr-epoch", res.generation, "pane-fresh")).toBe(true);
      expect(hub1.currentBindEpoch()).toBeGreaterThan(snapshotStartEpoch);

      // Reconcile with an empty snapshot captured at snapshotStartEpoch -> MUST KEEP thr-epoch!
      const staleReconcile = hub1.reconcileLivePanes([], new Set(), coreId, snapshotStartEpoch);
      expect(staleReconcile.unlocked).toEqual([]);
      expect(hub1.lockedPaneOf("thr-epoch")).toBe("pane-fresh");

      // Reconcile with a snapshot captured AFTER bind where pane-fresh now has mismatched thread OR mode -> DROPS lock!
      const afterBindEpoch = hub1.currentBindEpoch();
      const mismatchedThread = hub1.reconcileLivePanes(
        [{ pane_id: "pane-fresh", fap_thread: "thr-OTHER", fap_handoff_mode: "takeover" }],
        new Set(),
        coreId,
        afterBindEpoch,
      );
      expect(mismatchedThread.unlocked).toEqual(["thr-epoch"]);
      expect(hub1.isWriteLocked("thr-epoch")).toBe(false);
      // And thr-OTHER was recovered from the live pane's actual labels.
      expect(hub1.lockedPaneOf("thr-OTHER")).toBe("pane-fresh");

      // Mismatched mode on the same paneId & threadId also drops the persisted lock (and recovers the live mode).
      const mismatchedMode = hub1.reconcileLivePanes(
        [{ pane_id: "pane-fresh", fap_thread: "thr-OTHER", fap_handoff_mode: "co-attach" }],
        new Set(),
        coreId,
        hub1.currentBindEpoch(),
      );
      expect(mismatchedMode.unlocked).toEqual(["thr-OTHER"]);
      expect(hub1.isWriteLocked("thr-OTHER")).toBe(false);
      expect(hub1.handoffHoldOf("thr-OTHER")).toEqual({ paneId: "pane-fresh", mode: "co-attach" });
      await hub1.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("propagates real POSIX directory fsync I/O errors and tolerates unsupported fsync codes (Small #2)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-hub-fsync-"));
    const lockStatePath = join(dir, "fap-handoff-locks.json");
    const { privateStateFs } = await import("../../platform/private-state.ts");
    const origFsync = privateStateFs.fsyncSync;
    const origOpen = privateStateFs.openSync;
    const origClose = privateStateFs.closeSync;
    try {
      // Force writePrivateState's internal syncDirectory to fail (directorySynced: false) so verifyDirectorySync runs.
      const dirFds = new Set<number>();
      privateStateFs.openSync = ((path: Parameters<typeof origOpen>[0], flags: Parameters<typeof origOpen>[1], mode?: Parameters<typeof origOpen>[2]) => {
        const fd = origOpen(path, flags, mode);
        if (String(path) === dir) dirFds.add(fd);
        return fd;
      }) as typeof origOpen;
      privateStateFs.closeSync = ((fd: number) => {
        dirFds.delete(fd);
        return origClose(fd);
      }) as typeof origClose;
      privateStateFs.fsyncSync = ((fd: number) => {
        if (dirFds.has(fd)) {
          const err = Object.assign(new Error("simulated EIO"), { code: "EIO" });
          throw err;
        }
        return origFsync(fd);
      }) as typeof origFsync;

      // Real I/O error (EIO) on directory fsync -> bindHandoffPane returns false (does NOT claim durable success!)
      // while STILL keeping the in-memory lock active fail-closed!
      const upstream1 = fakeLink();
      const hubIoFail = createThreadHub(upstream1.link, {
        lockStatePath,
        herdrIdentity: () => "core-fsync",
        platform: "linux",
        verifyDirectorySync: () => { throw Object.assign(new Error("EIO"), { code: "EIO" }); },
      });
      hubIoFail.reconcileLivePanes([], new Set(), "core-fsync");
      const res1 = hubIoFail.reserveHandoff("thr-io", "takeover");
      expect(res1.ok).toBe(true);
      if (!res1.ok) throw new Error("expected reserve ok");
      expect(hubIoFail.bindHandoffPane("thr-io", res1.generation, "pane-io")).toBe(false);
      expect(hubIoFail.lockedPaneOf("thr-io")).toBe("pane-io");
      await hubIoFail.close();

      // Unsupported filesystem error (EINVAL) on directory fsync -> tolerated cleanly.
      const upstream2 = fakeLink();
      const hubUnsupported = createThreadHub(upstream2.link, {
        lockStatePath,
        herdrIdentity: () => "core-fsync",
        platform: "linux",
        verifyDirectorySync: () => { throw Object.assign(new Error("EINVAL"), { code: "EINVAL" }); },
      });
      hubUnsupported.reconcileLivePanes([], new Set(), "core-fsync");
      const res2 = hubUnsupported.reserveHandoff("thr-einval", "takeover");
      expect(res2.ok).toBe(true);
      if (!res2.ok) throw new Error("expected reserve ok");
      expect(hubUnsupported.bindHandoffPane("thr-einval", res2.generation, "pane-einval")).toBe(true);
      await hubUnsupported.close();
    } finally {
      privateStateFs.fsyncSync = origFsync;
      privateStateFs.openSync = origOpen;
      privateStateFs.closeSync = origClose;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("opens a dedicated upstream replay when a late subscriber requests from_seq or from_turn earlier than the shared buffer (Small #3)", async () => {
    const upstream = fakeLink();
    const hub = createThreadHub(upstream.link, { maxBufferEvents: 2 });
    try {
      // First subscriber opens live stream (starts at cursor 5) and pushes 3 events so seq 6 is evicted (buffer holds 7, 8).
      const sub1 = hub.subscribe({ thread: "thr-gap", until_idle: false })[Symbol.asyncIterator]();
      await upstream.waitForStreams(1);
      const shared = upstream.streams[0]!;
      shared.push({ kind: "cursor", seq: 5 });
      shared.push({ kind: "turn_started", seq: 6, turn_id: "t1", at: "2026-12-11T00:00:00Z", model: "claude" });
      shared.push({ kind: "turn_ended", seq: 7, turn_id: "t1", at: "2026-12-11T00:00:01Z", status: "success", response: "a" });
      shared.push({ kind: "turn_started", seq: 8, turn_id: "t2", at: "2026-12-11T00:00:02Z", model: "claude" });
      for (let i = 0; i < 4; i++) await sub1.next();

      // Late subscriber requesting from_seq: 1 (earlier than evicted seq 6) gets a DEDICATED upstream replay stream!
      const subLateSeq = hub.subscribe({ thread: "thr-gap", from_seq: 1, until_idle: false })[Symbol.asyncIterator]();
      await upstream.waitForStreams(2);
      expect(upstream.streams[1]!.params).toMatchObject({ thread: "thr-gap", from_seq: 1 });
      upstream.streams[1]!.push({ kind: "turn_started", seq: 1, turn_id: "t0", at: "2026-12-10T00:00:00Z", model: "claude" });
      const firstSeqEvent = await subLateSeq.next();
      expect(firstSeqEvent.value).toMatchObject({ kind: "turn_started", seq: 1, turn_id: "t0" });

      // Late subscriber requesting from_turn gets a DEDICATED upstream replay stream!
      const subLateTurn = hub.subscribe({ thread: "thr-gap", from_turn: "t0", until_idle: false })[Symbol.asyncIterator]();
      await upstream.waitForStreams(3);
      expect(upstream.streams[2]!.params).toMatchObject({ thread: "thr-gap", from_turn: "t0" });
      upstream.streams[2]!.push({ kind: "turn_ended", seq: 2, turn_id: "t0", at: "2026-12-10T00:00:01Z", status: "success", response: "old" });
      const firstTurnEvent = await subLateTurn.next();
      expect(firstTurnEvent.value).toMatchObject({ kind: "turn_ended", seq: 2, turn_id: "t0" });

      await subLateTurn.return?.();
      await subLateSeq.return?.();
      await sub1.return?.();
    } finally {
      await hub.close();
    }
  });
});
