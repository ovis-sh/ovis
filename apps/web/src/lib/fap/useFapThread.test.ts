import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement, useEffect } from "react";
import type { Delivered } from "../../../../../packages/fap-link/link.ts";
import { openPage, type Page } from "../page.fixture.ts";
import type { Transport, WebSocketLike } from "../transport.ts";
import { createWebOvisClient } from "./link.ts";
import { linkSupport } from "./support.ts";
import {
  createInitialFapThreadState,
  reduceFapEvent,
  useFapThread,
  type UseFapThreadOptions,
  type UseFapThreadResult,
} from "./useFapThread.ts";

function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const waiters: ((frame: Record<string, unknown>) => void)[] = [];
  let closedCount = 0;
  const socket = {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    readyState: 0,
    bufferedAmount: 0,
    binaryType: "blob" as BinaryType,
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    send(data: string) {
      const frame = JSON.parse(data) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else sent.push(frame);
    },
    close() {
      closedCount += 1;
      socket.readyState = 3;
      socket.onclose?.({ code: 1000 } as CloseEvent);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    socket: socket as unknown as WebSocketLike,
    get closedCount() {
      return closedCount;
    },
    open() {
      socket.readyState = 1;
      socket.onopen?.({} as Event);
    },
    refuse() {
      socket.readyState = 3;
      socket.onerror?.({} as Event);
      socket.onclose?.({ code: 1006 } as CloseEvent);
    },
    answer(frame: object) {
      socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
    },
    next: () =>
      sent.length > 0
        ? Promise.resolve(sent.shift() as Record<string, unknown>)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
  };
}

const FULL_HELLO = {
  link: 1,
  wire: 1,
  ops: [
    "thread_send",
    "thread_interrupt",
    "thread_set_model",
    "thread_set_reasoning",
    "request_answer",
    "entity_cancel",
  ],
  access: "operate",
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

describe("reduceFapEvent", () => {
  it("reduces V2 messages, streaming chunks, tool calls, plans, subagents, usage, config, requests, notices, and turns", () => {
    let state = createInitialFapThreadState({ model: "claude-sonnet-4-5" });

    const events: Delivered[] = [
      { kind: "cursor", seq: 0 },
      { kind: "info", v: 2, seq: 1, turn_id: "t1", at: "2026-12-11T00:00:00Z", title: "Refactor SDK" },
      {
        kind: "config",
        v: 2,
        seq: 2,
        turn_id: "t1",
        at: "2026-12-11T00:00:01Z",
        options: [
          { id: "model", currentValue: "claude-opus-4-6", options: ["claude-sonnet-4-5", "claude-opus-4-6"] },
          { id: "reasoning", currentValue: "high", options: ["low", "medium", "high"] },
        ],
      },
      { kind: "turn_started", seq: 3, turn_id: "t1", at: "2026-12-11T00:00:02Z", model: "claude-opus-4-6" },
      {
        kind: "message_chunk",
        v: 2,
        seq: 4,
        turn_id: "t1",
        at: "2026-12-11T00:00:03Z",
        message_id: "m1",
        role: "assistant",
        content: { type: "text", text: "Hello " },
      },
      {
        kind: "message_chunk",
        v: 2,
        seq: 5,
        turn_id: "t1",
        at: "2026-12-11T00:00:04Z",
        message_id: "m1",
        role: "assistant",
        content: { type: "text", text: "world" },
      },
      {
        kind: "tool_call",
        v: 2,
        seq: 6,
        turn_id: "t1",
        at: "2026-12-11T00:00:05Z",
        tool_call_id: "tc1",
        name: "bash",
        title: "Run tests",
        status: "in_progress",
      },
      {
        kind: "tool_call_chunk",
        v: 2,
        seq: 7,
        turn_id: "t1",
        at: "2026-12-11T00:00:06Z",
        tool_call_id: "tc1",
        content: { type: "text", text: "PASS 12 tests" },
      },
      {
        kind: "plan",
        v: 2,
        seq: 8,
        turn_id: "t1",
        at: "2026-12-11T00:00:07Z",
        plan_id: "p1",
        entries: [
          { id: "s1", text: "Wire SDK", status: "completed" },
          { id: "s2", text: "Build UI", status: "in_progress" },
        ],
      },
      {
        kind: "subagent",
        v: 2,
        seq: 9,
        turn_id: "t1",
        at: "2026-12-11T00:00:08Z",
        thread: "sub-1",
        title: "Verify build",
        agent_type: "verifier",
        state: "running",
      },
      {
        kind: "request",
        v: 2,
        seq: 10,
        turn_id: "t1",
        at: "2026-12-11T00:00:09Z",
        request_id: "req-1",
        request_kind: "approval",
        approval_kind: "command",
        title: "Allow git push?",
        description: "Push branch to origin",
        options: [
          { option_id: "allow", label: "Allow once", value: "allow" },
          { option_id: "deny", label: "Deny", value: "deny" },
        ],
        blocking: true,
      },
      {
        kind: "usage",
        v: 2,
        seq: 11,
        turn_id: "t1",
        at: "2026-12-11T00:00:10Z",
        input_tokens: 1200,
        output_tokens: 300,
        total_tokens: 1500,
        context_used: 45000,
        context_size: 200000,
        cost: { usd: 0.042, currency: "USD" },
      },
      {
        kind: "notice",
        v: 2,
        seq: 12,
        turn_id: "t1",
        at: "2026-12-11T00:00:11Z",
        severity: "warning",
        title: "Context approaching 25%",
      },
    ];

    for (const event of events) state = reduceFapEvent(state, event);

    expect(state.title).toBe("Refactor SDK");
    expect(state.turnStatus).toBe("running");
    expect(state.config.model).toBe("claude-opus-4-6");
    expect(state.config.reasoning).toBe("high");
    expect(state.config.availableModels).toEqual(["claude-opus-4-6", "claude-sonnet-4-5"]);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({ id: "m1", role: "assistant", text: "Hello world", streaming: true });
    expect(state.toolCalls).toHaveLength(1);
    expect(state.toolCalls[0]).toMatchObject({ id: "tc1", name: "bash", outputText: "PASS 12 tests", status: "in_progress" });
    expect(state.plans).toHaveLength(1);
    expect(state.plans[0]?.entries).toHaveLength(2);
    expect(state.subagents).toHaveLength(1);
    expect(state.subagents[0]).toMatchObject({ id: "sub-1", title: "Verify build", state: "running", cancellable: true });
    expect(state.pendingRequests).toHaveLength(1);
    expect(state.pendingRequests[0]?.options.map((opt) => opt.label)).toEqual(["Allow once", "Deny"]);
    expect(state.usage).toMatchObject({ contextUsed: 45000, contextSize: 200000, totalTokens: 1500, costUsd: 0.042 });
    expect(state.notices).toHaveLength(1);

    // Resolve request, remove plan, finalize message, end turn
    state = reduceFapEvent(state, {
      kind: "request_resolved",
      v: 2,
      seq: 13,
      turn_id: "t1",
      at: "2026-12-11T00:00:12Z",
      request_id: "req-1",
      outcome: "answered",
      answer: "allow",
    });
    state = reduceFapEvent(state, {
      kind: "plan_removed",
      v: 2,
      seq: 14,
      turn_id: "t1",
      at: "2026-12-11T00:00:13Z",
      plan_id: "p1",
    });
    state = reduceFapEvent(state, {
      kind: "message",
      v: 2,
      seq: 15,
      turn_id: "t1",
      at: "2026-12-11T00:00:14Z",
      message_id: "m1",
      role: "assistant",
      content: [{ type: "text", text: "Hello world!" }],
    });
    state = reduceFapEvent(state, {
      kind: "turn_ended",
      seq: 16,
      turn_id: "t1",
      at: "2026-12-11T00:00:15Z",
      status: "success",
      response: "Hello world!",
    });

    expect(state.pendingRequests).toHaveLength(0);
    expect(state.plans).toHaveLength(0);
    expect(state.messages[0]).toMatchObject({ id: "m1", text: "Hello world!", streaming: false });
    expect(state.turnStatus).toBe("idle");
    expect(state.interrupting).toBe(false);
    expect(state.lastTurnStatus).toBe("success");
  });
});

describe("useFapThread hook", () => {
  let page: Page | undefined;

  afterEach(async () => {
    if (page !== undefined) {
      await page.close();
      page = undefined;
    }
  });

  async function mountHook(initialOptions: UseFapThreadOptions): Promise<{
    latest: () => UseFapThreadResult;
    rerender: (nextOptions: UseFapThreadOptions) => Promise<void>;
    unmount: () => Promise<void>;
    waitForState: (
      predicate: (value: UseFapThreadResult) => boolean,
      label: string,
      timeoutMs?: number,
    ) => Promise<UseFapThreadResult>;
  }> {
    page = openPage("https://ovis.test/");
    let current!: UseFapThreadResult;
    const listeners = new Set<(value: UseFapThreadResult) => void>();
    function Harness({ options }: { options: UseFapThreadOptions }) {
      current = useFapThread(options);
      useEffect(() => {
        for (const listener of listeners) listener(current);
      });
      return null;
    }
    await page.render(createElement(Harness, { options: initialOptions }));
    const waitForState = (
      predicate: (value: UseFapThreadResult) => boolean,
      label: string,
      timeoutMs = 5_000,
    ): Promise<UseFapThreadResult> => {
      if (predicate(current)) return Promise.resolve(current);
      return new Promise<UseFapThreadResult>((resolve, reject) => {
        const onUpdate = (value: UseFapThreadResult) => {
          if (predicate(value)) {
            clearTimeout(timer);
            listeners.delete(onUpdate);
            resolve(value);
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(onUpdate);
          reject(new Error(`Timed out waiting for ${label}`));
        }, timeoutMs);
        listeners.add(onUpdate);
      });
    };
    return {
      latest: () => current,
      rerender: (nextOptions: UseFapThreadOptions) => page!.render(createElement(Harness, { options: nextOptions })),
      unmount: () => page!.render(null),
      waitForState,
    };
  }

  it("reports unavailable gracefully when FAP is not offered on the host", async () => {
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      async () => 200,
      () => true,
    );

    const { latest, waitForState } = await mountHook({ threadId: "thr-1", bootId: "boot-old", support });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable state");

    expect(latest().connectionStatus).toBe("unavailable");
    expect(latest().unavailable).toEqual({ reason: "not_offered" });
  });

  it("closes the connecting socket immediately without probing when unmounted while hello is unanswered", async () => {
    const fake = fakeSocket();
    let probeCalls = 0;
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => {
        probeCalls += 1;
        return 200;
      },
      () => true,
    );

    const { unmount } = await mountHook({ threadId: "thr-hang", bootId: "boot-hang", support });
    const helloFrame = await fake.next();
    expect(helloFrame["method"]).toBe("hello");
    expect(fake.closedCount).toBe(0);

    // Unmount without ever answering hello().
    await unmount();

    expect(fake.closedCount).toBe(1);
    expect(fake.socket.readyState).toBe(3);
    expect(probeCalls).toBe(0);
  });

  it("sets optimistic interrupting state immediately on interrupt() and clears on turn_ended", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({ threadId: "thr-int", bootId: "boot-1", support });

    const helloFrame = await fake.next();
    expect(helloFrame["method"]).toBe("hello");
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
    });

    const subFrame = await fake.next();
    expect(subFrame).toMatchObject({ method: "subscribe", params: { thread: "thr-int", replay: true, vocabulary: 2 } });
    const subId = subFrame["id"] as number;
    await fake.next(); // initial credit frame
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      fake.answer({ jsonrpc: "2.0", method: "event", params: { sub: subId, event: { kind: "cursor", seq: 0 } } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: { sub: subId, event: { kind: "turn_started", seq: 1, turn_id: "t1", at: "2026-12-11T00:00:00Z", model: "claude-opus-4-6" } },
      });
    });

    expect(latest().state.turnStatus).toBe("running");
    expect(latest().state.interrupting).toBe(false);

    // Click interrupt: UI enters optimistic interrupting state BEFORE RPC reply arrives.
    let interruptPromise!: Promise<void>;
    await act(async () => {
      interruptPromise = latest().interrupt();
    });
    expect(latest().state.interrupting).toBe(true);

    const interruptFrame = await fake.next();
    expect(interruptFrame).toMatchObject({ method: "call", params: { op: "thread_interrupt", params: { thread: "thr-int" } } });

    // RPC resolves, but claude-sdk teardown hasn't emitted turn_ended yet -> still interrupting.
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: interruptFrame["id"], result: { kind: "ok" } });
      await interruptPromise;
    });
    expect(latest().state.interrupting).toBe(true);

    // Once turn_ended arrives, interrupting clears.
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { kind: "turn_ended", seq: 2, turn_id: "t1", at: "2026-12-11T00:00:01Z", status: "interrupted", response: "" },
        },
      });
    });
    expect(latest().state.interrupting).toBe(false);
    expect(latest().state.turnStatus).toBe("idle");
  });

  it("handles openInTerminal takeover, writes_held, and releaseHandoff through @ovis/sdk", async () => {
    const fake = fakeSocket();
    const fetchCalls: { path: string; method: string; body: unknown }[] = [];
    const customTransport: Transport = {
      kind: "native",
      async fetch(input, init) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        fetchCalls.push({ path, method: init?.method ?? "GET", body });
        if (path === "/api/fap/handoff-terminal") {
          return Response.json({
            ok: true,
            workspaceId: "ws-1",
            tabId: "tab-1",
            paneId: "pane-99",
            mode: "takeover",
            requiresLock: true,
            warning: "Exclusive terminal takeover active.",
          });
        }
        if (path === "/api/fap/release-handoff") {
          return Response.json({ ok: true, released: true, thread: "thr-h" });
        }
        return Response.json({ ok: true });
      },
      openSocket: () => fake.socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({
      threadId: "thr-h",
      bootId: "boot-1",
      support,
      transport: customTransport,
    });

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
    });
    const subFrame = await fake.next();
    await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    let result: unknown;
    await act(async () => {
      result = await latest().openInTerminal("takeover");
    });

    expect(result).toMatchObject({
      workspaceId: "ws-1",
      tabId: "tab-1",
      paneId: "pane-99",
      mode: "takeover",
      warning: "Exclusive terminal takeover active.",
    });
    expect(latest().writesHeld).toMatchObject({ paneId: "pane-99", reason: "handed_off_to_pane" });
    expect(fetchCalls[0]).toEqual({
      path: "/api/fap/handoff-terminal",
      method: "POST",
      body: { thread: "thr-h", mode: "takeover" },
    });

    await act(async () => {
      await latest().releaseHandoff();
    });
    expect(latest().writesHeld).toBeUndefined();
    expect(fetchCalls[1]).toEqual({
      path: "/api/fap/release-handoff",
      method: "POST",
      body: { thread: "thr-h", paneId: "pane-99" },
    });
  });

  it("handles writes_held returned on send and surfaces read-only access", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({ threadId: "thr-rw", bootId: "boot-1", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
    });
    const subFrame = await fake.next();
    await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest().send("hello");
    });
    const callFrame = await fake.next();
    expect(callFrame).toMatchObject({ method: "call", params: { op: "thread_send" } });
    let sendResult: boolean | undefined;
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: callFrame["id"],
        result: {
          kind: "error",
          error: {
            code: "writes_held",
            message: "Handed off to terminal pane",
            details: { reason: "handed_off_to_pane", pane_id: "pane-42" },
          },
        },
      });
      sendResult = await sendPromise;
    });

    expect(sendResult).toBe(false);
    expect(latest().writesHeld).toEqual({
      reason: "handed_off_to_pane",
      paneId: undefined,
      message: "Writes are currently held.",
    });
  });

  it("hydrates writesHeld immediately from initial thread_read handed_off_to_pane on mount/remount", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({ threadId: "thr-held", bootId: "boot-1", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...FULL_HELLO, ops: [...FULL_HELLO.ops, "thread_read"] },
      });
    });

    const readFrame = await fake.next();
    expect(readFrame).toMatchObject({
      method: "call",
      params: { op: "thread_read", params: { thread: "thr-held", limit: 1 } },
    });
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: readFrame["id"],
        result: { kind: "ok", thread: "thr-held", handed_off_to_pane: "pane-t3" },
      });
    });

    const subFrame = await fake.next();
    expect(subFrame["method"]).toBe("subscribe");
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    expect(latest().connectionStatus).toBe("connected");
    expect(latest().writesHeld).toEqual({
      reason: "handed_off_to_pane",
      paneId: "pane-t3",
      message: "Thread thr-held is handed off to terminal pane pane-t3.",
    });
  });

  it("prefetches agents.models() even when an explicit client prop is supplied", async () => {
    const fake = fakeSocket();
    const customTransport: Transport = {
      kind: "native",
      fetch: async () => Response.json({ ok: true }),
      openSocket: () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };
    const client = createWebOvisClient(customTransport);

    try {
      const { latest, waitForState } = await mountHook({
        threadId: "thr-models",
        bootId: "boot-1",
        harness: "codex",
        client,
      });

      const helloFrame = await fake.next();
      expect(helloFrame["method"]).toBe("hello");
      await act(async () => {
        fake.answer({
          jsonrpc: "2.0",
          id: helloFrame["id"],
          result: { ...FULL_HELLO, ops: [...FULL_HELLO.ops, "models"] },
        });
      });

      // Next frames are models call + subscribe (+ credit); order between them may interleave so inspect both.
      const seenFrames = [await fake.next(), await fake.next(), await fake.next()];
      const modelsFrame = seenFrames.find(
        (frame) => frame["method"] === "call" && (frame["params"] as { op?: string } | undefined)?.op === "models",
      );
      const subFrame = seenFrames.find((frame) => frame["method"] === "subscribe");
      expect(modelsFrame).toMatchObject({
        method: "call",
        params: { op: "models", params: { harness: "codex" } },
      });
      expect(subFrame).toBeDefined();

      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: subFrame!["id"], result: { sub: subFrame!["id"] } });
        fake.answer({
          jsonrpc: "2.0",
          id: modelsFrame!["id"],
          result: { kind: "ok", models: ["gpt-5.4", "gpt-5.4-mini"] },
        });
      });

      await waitForState(
        (state) => state.state.config.availableModels.length === 2,
        "prefetched model list",
      );
      expect(latest().state.config.availableModels).toEqual(["gpt-5.4", "gpt-5.4-mini"]);
    } finally {
      await act(async () => {
        await client.close();
      });
    }
  });

  it("rolls back optimistic cancelling state and surfaces error when cancelEntity fails", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({ threadId: "thr-cancel", bootId: "boot-1", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
    });
    const subFrame = await fake.next();
    const subId = subFrame["id"] as number;
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "subagent",
            v: 2,
            seq: 1,
            turn_id: "t1",
            at: "2026-12-11T00:00:00Z",
            thread: "sub-1",
            title: "Worker",
            state: "running",
          },
        },
      });
    });

    expect(latest().state.subagents[0]).toMatchObject({ id: "sub-1", state: "running", cancellable: true });

    let cancelPromise!: Promise<void>;
    await act(async () => {
      cancelPromise = latest().cancelEntity("sub-1", "subagent");
    });
    expect(latest().state.subagents[0]).toMatchObject({ id: "sub-1", state: "cancelling", cancellable: false });

    const cancelFrame = await fake.next();
    expect(cancelFrame).toMatchObject({
      method: "call",
      params: { op: "entity_cancel", params: { thread: "thr-cancel", entity: "subagent", entity_id: "sub-1" } },
    });

    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: cancelFrame["id"],
        result: {
          kind: "error",
          error: { code: "device_unavailable", message: "Cancel rejected by host" },
        },
      });
      await cancelPromise;
    });

    expect(latest().state.subagents[0]).toMatchObject({ id: "sub-1", state: "running", cancellable: true });
    expect(latest().actionError).toBe("Failed to reach the Ovis host.");
  });

  it("skips models prefetch when harness is omitted and sends level on setReasoning", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({ threadId: "thr-rsn", bootId: "boot-1", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...FULL_HELLO, ops: [...FULL_HELLO.ops, "models"] },
      });
    });

    // Without a harness, subscribe is sent immediately without calling models().
    const subFrame = await fake.next();
    expect(subFrame["method"]).toBe("subscribe");
    const subId = subFrame["id"] as number;
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
    });

    let reasoningPromise!: Promise<void>;
    await act(async () => {
      reasoningPromise = latest().setReasoning("high");
    });
    const rsnFrame = await fake.next();
    expect(rsnFrame).toMatchObject({
      method: "call",
      params: { op: "thread_set_reasoning", params: { thread: "thr-rsn", level: "high" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: rsnFrame["id"], result: { kind: "ok" } });
      await reasoningPromise;
    });
    expect(latest().state.config.reasoning).toBe("high");
  });

  it("aborts an in-flight openInTerminal request and suppresses onTerminalHandoff when unmounted", async () => {
    const fake = fakeSocket();
    const heldResponse = Promise.withResolvers<Response>();
    const handoffStarted = Promise.withResolvers<AbortSignal | null | undefined>();
    const handoffCallbacks: unknown[] = [];

    const customTransport: Transport = {
      kind: "native",
      fetch(input, init) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (path === "/api/fap/handoff-terminal") {
          handoffStarted.resolve(init?.signal);
          return heldResponse.promise;
        }
        return Promise.resolve(Response.json({ ok: true }));
      },
      openSocket: () => fake.socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, unmount } = await mountHook({
      threadId: "thr-unmount-handoff",
      bootId: "boot-1",
      support,
      transport: customTransport,
      onTerminalHandoff: (result) => {
        handoffCallbacks.push(result);
      },
    });

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
    });
    const subFrame = await fake.next();
    await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    let handoffPromise!: Promise<unknown>;
    await act(async () => {
      handoffPromise = latest().openInTerminal("auto");
    });

    const signal = await handoffStarted.promise;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await unmount();
    expect(signal?.aborted).toBe(true);

    // Even if the underlying fetch resolves late after unmount, onTerminalHandoff must not fire.
    heldResponse.resolve(
      Response.json({
        ok: true,
        workspaceId: "ws-late",
        tabId: "tab-late",
        paneId: "pane-late",
        mode: "fork",
      }),
    );
    expect(await handoffPromise).toBeUndefined();
    expect(handoffCallbacks).toEqual([]);
  });

  it("aborts an in-flight openInTerminal request and suppresses stale callbacks when threadId changes", async () => {
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const heldResponse = Promise.withResolvers<Response>();
    const handoffStarted = Promise.withResolvers<AbortSignal | null | undefined>();
    const handoffCallbacks: unknown[] = [];

    const customTransport: Transport = {
      kind: "native",
      fetch(input, init) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (path === "/api/fap/handoff-terminal") {
          handoffStarted.resolve(init?.signal);
          return heldResponse.promise;
        }
        return Promise.resolve(Response.json({ ok: true }));
      },
      openSocket: () => sockets.at(-1)!.socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const support = linkSupport(
      () => {
        const next = fakeSocket();
        sockets.push(next);
        queueMicrotask(() => next.open());
        return next.socket;
      },
      async () => 426,
      () => true,
    );

    const baseOptions: Omit<UseFapThreadOptions, "threadId"> = {
      bootId: "boot-1",
      support,
      transport: customTransport,
      onTerminalHandoff: (result) => {
        handoffCallbacks.push(result);
      },
    };

    const { latest, rerender } = await mountHook({ ...baseOptions, threadId: "thr-a" });
    const socketA = sockets[0]!;
    const helloA = await socketA.next();
    await act(async () => {
      socketA.answer({ jsonrpc: "2.0", id: helloA["id"], result: FULL_HELLO });
    });
    const subA = await socketA.next();
    await socketA.next();
    await act(async () => {
      socketA.answer({ jsonrpc: "2.0", id: subA["id"], result: { sub: subA["id"] } });
    });

    let handoffPromise!: Promise<unknown>;
    await act(async () => {
      handoffPromise = latest().openInTerminal("takeover");
    });

    const signal = await handoffStarted.promise;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    // Switch to another thread while thr-a's handoff request is still pending.
    await rerender({ ...baseOptions, threadId: "thr-b" });
    expect(signal?.aborted).toBe(true);

    const socketB = sockets[1]!;
    const helloB = await socketB.next();
    await act(async () => {
      socketB.answer({ jsonrpc: "2.0", id: helloB["id"], result: FULL_HELLO });
    });
    const subB = await socketB.next();
    await socketB.next();
    await act(async () => {
      socketB.answer({ jsonrpc: "2.0", id: subB["id"], result: { sub: subB["id"] } });
    });

    // Late resolution from thr-a must neither call onTerminalHandoff nor pollute thr-b's state.
    await act(async () => {
      heldResponse.resolve(
        Response.json({
          ok: true,
          workspaceId: "ws-stale",
          tabId: "tab-stale",
          paneId: "pane-stale",
          mode: "takeover",
          requiresLock: true,
        }),
      );
      expect(await handoffPromise).toBeUndefined();
    });

    expect(handoffCallbacks).toEqual([]);
    expect(latest().handoffResult).toBeUndefined();
    expect(latest().writesHeld).toBeUndefined();
    expect(latest().handoffPending).toBe(false);
  });

  it("keeps cold replay of historical failures silent and delivers subsequent live failures cleanly", async () => {
    const fake = fakeSocket();
    const liveEvents: Delivered[] = [];
    const fetchCalls: string[] = [];
    const handoffCallbacks: unknown[] = [];

    const customTransport: Transport = {
      kind: "native",
      async fetch(input) {
        fetchCalls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        return Response.json({ ok: true });
      },
      openSocket: () => fake.socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest } = await mountHook({
      threadId: "thr-replay-fail",
      bootId: "boot-replay",
      support,
      transport: customTransport,
      onTerminalHandoff: (result) => handoffCallbacks.push(result),
      onLiveEvent: (event) => liveEvents.push(event),
    });

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
    });
    const subFrame = await fake.next();
    await fake.next(); // credit
    const subId = subFrame["id"] as number;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
    });

    // Cold replay: historical failed turn, error notice, and state: "failed" before replay_complete.
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            v: 2,
            kind: "notice",
            seq: 1,
            at: "2026-12-11T00:00:01Z",
            severity: "error",
            title: "Historical failure",
            description: "Old turn failed before reconnect.",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "turn_ended",
            seq: 2,
            turn_id: "turn-old",
            at: "2026-12-11T00:00:02Z",
            status: "failed",
            response: "",
            error: "Previous command exited 1",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { v: 2, kind: "state", seq: 3, at: "2026-12-11T00:00:03Z", state: "failed" },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { v: 2, kind: "replay_complete", seq: 4, at: "2026-12-11T00:00:04Z" },
        },
      });
    });

    expect(latest().state.replayComplete).toBe(true);
    expect(latest().state.notices).toHaveLength(1);
    expect(latest().state.notices[0]?.title).toBe("Historical failure");
    expect(latest().state.lastTurnStatus).toBe("failed");
    expect(latest().state.lastTurnError).toBe("Previous command exited 1");
    expect(latest().state.turnStatus).toBe("idle");
    expect(latest().actionError).toBeUndefined();
    expect(liveEvents).toEqual([]);
    expect(handoffCallbacks).toEqual([]);
    expect(fetchCalls).toEqual([]);

    // Subsequent live failure after replay_complete updates cleanly and notifies live listeners.
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "turn_started",
            seq: 5,
            turn_id: "turn-live",
            at: "2026-12-11T00:00:05Z",
            model: "claude-opus-4-6",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "turn_ended",
            seq: 6,
            turn_id: "turn-live",
            at: "2026-12-11T00:00:06Z",
            status: "failed",
            response: "",
            error: "Live turn failed",
          },
        },
      });
    });

    expect(latest().state.lastTurnStatus).toBe("failed");
    expect(latest().state.lastTurnError).toBe("Live turn failed");
    expect(latest().state.turnStatus).toBe("idle");
    expect(latest().actionError).toBeUndefined();
    expect(liveEvents).toHaveLength(2);
    expect(liveEvents[1]).toMatchObject({ kind: "turn_ended", turn_id: "turn-live", status: "failed" });
    expect(handoffCallbacks).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });

  it("handles 403 feature_disabled, 404, and 400 from handoff endpoints gracefully without crashing", async () => {
    for (const [status, payload] of [
      [403, { error: { code: "feature_disabled", message: "Disabled" } }],
      [404, { error: "not_found" }],
      [400, { code: "invalid_arguments" }],
    ] as const) {
      const fake = fakeSocket();
      const customTransport: Transport = {
        kind: "native",
        async fetch() {
          return new Response(JSON.stringify(payload), {
            status,
            headers: { "content-type": "application/json" },
          });
        },
        openSocket: () => fake.socket,
        openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
        resourceUrl: (path) => path,
      };
      const support = linkSupport(
        () => {
          queueMicrotask(() => fake.open());
          return fake.socket;
        },
        async () => 426,
        () => true,
      );

      const { latest } = await mountHook({
        threadId: `thr-err-${status}`,
        bootId: `boot-err-${status}`,
        support,
        transport: customTransport,
      });

      const helloFrame = await fake.next();
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: FULL_HELLO });
      });
      const subFrame = await fake.next();
      await fake.next();
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
      });

      let result: unknown;
      await act(async () => {
        result = await latest().openInTerminal("auto");
      });

      expect(result).toBeUndefined();
      expect(latest().writesHeld).toBeUndefined();
      expect(latest().handoffPending).toBe(false);
      expect(latest().actionError).toBeTruthy();

      await page?.close();
      page = undefined;
    }
  });
});
