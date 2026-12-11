import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage, type Page } from "../page.fixture.ts";
import type { WebSocketLike } from "../transport.ts";
import { linkSupport, type LinkSupportHandle } from "./support.ts";
import { parseFapHarnessList, useFapThreads, type UseFapThreadsOptions, type UseFapThreadsResult } from "./useFapThreads.ts";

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
    answer(frame: object) {
      socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
    },
    next: () =>
      sent.length > 0
        ? Promise.resolve(sent.shift() as Record<string, unknown>)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
  };
}

const HELLO_BASE = {
  link: 1,
  wire: 1,
  ops: ["thread_list", "thread_create", "harnesses"],
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

describe("useFapThreads hook", () => {
  let page: Page | undefined;

  afterEach(async () => {
    if (page !== undefined) {
      await page.close();
      page = undefined;
    }
  });

  async function mountHook(initialOptions: UseFapThreadsOptions): Promise<{
    latest: () => UseFapThreadsResult;
    unmount: () => Promise<void>;
    waitForState: (
      predicate: (value: UseFapThreadsResult) => boolean,
      label: string,
      timeoutMs?: number,
    ) => Promise<UseFapThreadsResult>;
  }> {
    page = openPage("https://ovis.test/");
    let current!: UseFapThreadsResult;
    const listeners = new Set<(value: UseFapThreadsResult) => void>();

    function Harness({ options }: { options: UseFapThreadsOptions }) {
      current = useFapThreads(options);
      useEffect(() => {
        for (const listener of listeners) listener(current);
      });
      return null;
    }

    await page.render(createElement(Harness, { options: initialOptions }));

    const waitForState = (
      predicate: (value: UseFapThreadsResult) => boolean,
      label: string,
      timeoutMs = 5_000,
    ): Promise<UseFapThreadsResult> => {
      if (predicate(current)) return Promise.resolve(current);
      return new Promise<UseFapThreadsResult>((resolve, reject) => {
        const onUpdate = (value: UseFapThreadsResult) => {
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
      unmount: () => page!.render(null),
      waitForState,
    };
  }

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

    const { unmount } = await mountHook({ bootId: "boot-hang", support });
    const helloFrame = await fake.next();
    expect(helloFrame["method"]).toBe("hello");
    expect(fake.closedCount).toBe(0);

    // Unmount without ever answering hello().
    await unmount();

    expect(fake.closedCount).toBe(1);
    expect(fake.socket.readyState).toBe(3);
    expect(probeCalls).toBe(0);
  });

  it("omits all_scope on thread_list and refresh when hello grants read-only access", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, waitForState } = await mountHook({ bootId: "boot-ro", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...HELLO_BASE, access: "read" },
      });
    });

    const firstCall = await fake.next();
    const secondCall = await fake.next();
    const calls = [firstCall, secondCall];
    const listCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "thread_list");
    const harnessesCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "harnesses");
    expect(listCall).toEqual({
      jsonrpc: "2.0",
      id: listCall!["id"],
      method: "call",
      params: { op: "thread_list", params: {} },
    });
    expect(harnessesCall).toBeDefined();

    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: listCall!["id"],
        result: { kind: "ok", threads: [{ thread: "thr-ws-1", name: "Scoped Thread" }] },
      });
      fake.answer({
        jsonrpc: "2.0",
        id: harnessesCall!["id"],
        result: { kind: "ok", harnesses: ["claude"] },
      });
    });

    await waitForState((state) => !state.loading && state.threads.length === 1, "read-only thread list");
    expect(latest().readOnly).toBe(true);
    expect(latest().threads[0]).toMatchObject({ id: "thr-ws-1", title: "Scoped Thread" });

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = latest().refresh();
    });
    const refreshCall = await fake.next();
    expect(refreshCall).toEqual({
      jsonrpc: "2.0",
      id: refreshCall["id"],
      method: "call",
      params: { op: "thread_list", params: {} },
    });
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: refreshCall["id"],
        result: { kind: "ok", threads: [{ thread: "thr-ws-2", name: "Refreshed Scoped" }] },
      });
      await refreshPromise;
    });
    expect(latest().threads[0]).toMatchObject({ id: "thr-ws-2", title: "Refreshed Scoped" });
  });

  it("requests all_scope: true on thread_list when hello grants operate access", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, waitForState } = await mountHook({ bootId: "boot-op", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...HELLO_BASE, access: "operate" },
      });
    });

    const firstCall = await fake.next();
    const secondCall = await fake.next();
    const calls = [firstCall, secondCall];
    const listCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "thread_list");
    const harnessesCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "harnesses");
    expect(listCall).toEqual({
      jsonrpc: "2.0",
      id: listCall!["id"],
      method: "call",
      params: { op: "thread_list", params: { all_scope: true } },
    });

    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall!["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessesCall!["id"], result: { kind: "ok", harnesses: ["claude"] } });
    });

    await waitForState((state) => !state.loading, "operate thread list");
    expect(latest().readOnly).toBe(false);
  });

  it("moves to unavailable on connect() rejection and post-hello link loss, and reconnects on manual retry()", async () => {
    let connectAttempt = 0;
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support: LinkSupportHandle = {
      async connect() {
        connectAttempt += 1;
        if (connectAttempt === 1) {
          throw new Error("network unreachable");
        }
        const fake = fakeSocket();
        sockets.push(fake);
        queueMicrotask(() => fake.open());
        const real = linkSupport(
          () => fake.socket,
          async () => 426,
          () => true,
        );
        return real.connect("boot-retry");
      },
      reset() {},
    };

    const { latest, waitForState } = await mountHook({ bootId: "boot-retry", support });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after connect rejection");
    expect(latest().unavailable).toEqual({ reason: "lost" });
    expect(latest().loading).toBe(false);

    // Manual retry connects cleanly.
    await act(async () => {
      latest().retry();
    });
    const firstSocket = sockets[0]!;
    const hello1 = await firstSocket.next();
    await act(async () => {
      firstSocket.answer({ jsonrpc: "2.0", id: hello1["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const callA = await firstSocket.next();
    const callB = await firstSocket.next();
    const list1 = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harness1 = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      firstSocket.answer({ jsonrpc: "2.0", id: list1["id"], result: { kind: "ok", threads: [] } });
      firstSocket.answer({ jsonrpc: "2.0", id: harness1["id"], result: { kind: "ok", harnesses: ["claude"] } });
    });
    await waitForState((state) => state.connectionStatus === "connected" && !state.loading, "connected after retry");

    // Unexpected post-hello socket close moves to unavailable instead of leaving a usable-looking UI.
    await act(async () => {
      firstSocket.socket.close();
    });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after post-hello drop");

    // Manual retry reconnects on a fresh socket.
    await act(async () => {
      latest().retry();
    });
    const secondSocket = sockets[1]!;
    const hello2 = await secondSocket.next();
    await act(async () => {
      secondSocket.answer({ jsonrpc: "2.0", id: hello2["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    await waitForState((state) => state.connectionStatus === "connected", "reconnected after second retry");
  });

  it("fails closed as read-only when hello.access is missing or unknown", async () => {
    for (const accessValue of [undefined, "unknown"]) {
      let createCalls = 0;
      const fakeLink = {
        mode: "operate" as const,
        ended: new Promise<never>(() => {}),
        opened: () => true,
        async hello() {
          return {
            link: 1 as const,
            wire: 1,
            ops: ["thread_list", "thread_create", "harnesses"],
            preset_ceiling: "auto" as const,
            ...(accessValue !== undefined ? { access: accessValue } : {}),
          } as unknown as Awaited<ReturnType<import("./link.ts").FapLink["hello"]>>;
        },
        async call(op: string) {
          if (op === "thread_create") createCalls += 1;
          if (op === "thread_list") return { kind: "ok" as const, threads: [] };
          if (op === "harnesses") return { kind: "ok" as const, harnesses: ["claude"] };
          return { kind: "ok" as const };
        },
        subscribe() {
          return { async *[Symbol.asyncIterator]() {} };
        },
        async close() {},
        cancel() {},
        async [Symbol.asyncDispose]() {},
      };
      const support: LinkSupportHandle = {
        async connect() {
          return { link: fakeLink };
        },
        reset() {},
      };

      const { latest, waitForState, unmount } = await mountHook({ bootId: `boot-${String(accessValue)}`, support });
      await waitForState((state) => state.connectionStatus === "connected" && !state.loading, "connected read-only");
      expect(latest().readOnly).toBe(true);
      const created = await latest().createThread({ harness: "claude" });
      expect(created).toBeUndefined();
      expect(createCalls).toBe(0);
      await unmount();
      await page?.close();
      page = undefined;
    }
  });

  it("never injects an unoffered URL fap_harness into the harness choices or thread_create", async () => {
    expect(parseFapHarnessList({ harnesses: ["claude", "codex"] })).toEqual(["claude", "codex"]);

    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, waitForState } = await mountHook({
      bootId: "boot-unoffered",
      harness: "unoffered-agent",
      support,
    });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const callA = await fake.next();
    const callB = await fake.next();
    const listCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harnessCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: ["claude", "codex"] } });
    });

    await waitForState((state) => !state.loading, "loaded offered harnesses");
    expect(latest().harnesses).toEqual(["claude", "codex"]);
    expect(latest().harnesses).not.toContain("unoffered-agent");

    let createPromise!: ReturnType<UseFapThreadsResult["createThread"]>;
    await act(async () => {
      createPromise = latest().createThread();
    });
    const createCall = await fake.next();
    expect(createCall).toMatchObject({
      method: "call",
      params: { op: "thread_create", params: {} },
    });
    expect((createCall["params"] as { params: Record<string, unknown> }).params["harness"]).toBeUndefined();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: createCall["id"], result: { kind: "ok", thread: "thr-default" } });
      await createPromise;
    });
  });

  it("offers only the harnesses the host lists: none before its list, none for an empty list, and refuses another", async () => {
    expect(parseFapHarnessList({ harnesses: [] })).toEqual([]);
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );
    const { latest, waitForState } = await mountHook({ bootId: "boot-empty-harnesses", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const callA = await fake.next();
    const callB = await fake.next();
    // the host has not answered yet: no choice is offered
    expect(latest().harnesses).toEqual([]);
    const listCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harnessCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: [] } });
    });
    await waitForState((state) => !state.loading, "loaded an empty harness list");
    expect(latest().harnesses).toEqual([]);

    let refused: Awaited<ReturnType<UseFapThreadsResult["createThread"]>> | "pending" = "pending";
    await act(async () => {
      refused = await latest().createThread({ harness: "claude" });
    });
    expect(refused).toBeUndefined();
    expect(latest().error).toContain("not offered");
  });
});
