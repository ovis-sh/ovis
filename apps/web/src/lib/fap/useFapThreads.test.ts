import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage, type Page } from "../page.fixture.ts";
import type { WebSocketLike } from "../transport.ts";
import { linkSupport } from "./support.ts";
import { useFapThreads, type UseFapThreadsOptions, type UseFapThreadsResult } from "./useFapThreads.ts";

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
});
