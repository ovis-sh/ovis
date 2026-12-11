import { describe, expect, it } from "bun:test";
import type { Transport, WebSocketLike } from "../transport.ts";
import { createWebOvisTransport, LinkUnavailableError, socketLink, StreamEndedError } from "./link.ts";
import { linkSupport } from "./support.ts";

/** A socket held in memory: the test opens or refuses it, reads what the link sent, and answers. */
function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const waiters: ((frame: Record<string, unknown>) => void)[] = [];
  const socket = {
    CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3,
    readyState: 0, bufferedAmount: 0, binaryType: "blob" as BinaryType,
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    send(data: string) {
      const frame = JSON.parse(data) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(frame); else sent.push(frame);
    },
    close() { socket.readyState = 3; socket.onclose?.({ code: 1000 } as CloseEvent); },
    addEventListener() {}, removeEventListener() {},
  };
  return {
    socket: socket as unknown as WebSocketLike,
    open() { socket.readyState = 1; socket.onopen?.({} as Event); },
    refuse() { socket.readyState = 3; socket.onerror?.({} as Event); socket.onclose?.({ code: 1006 } as CloseEvent); },
    answer(frame: object) { socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent); },
    next: () => sent.length > 0 ? Promise.resolve(sent.shift() as Record<string, unknown>) : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
  };
}

const HELLO = { link: 1, wire: 1, ops: ["thread_list"], access: "operate", preset_ceiling: "auto" };

describe("the web's agent link", () => {
  it("calls a host whose socket never opens not offering, and does not try it again for that boot", async () => {
    const opened: ReturnType<typeof fakeSocket>[] = [];
    const support = linkSupport(() => { const fake = fakeSocket(); opened.push(fake); queueMicrotask(() => fake.refuse()); return fake.socket; }, async () => 200, () => true);
    expect(await support.connect("boot-a")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(await support.connect("boot-a")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(opened).toHaveLength(1);
    expect(await support.connect("boot-b")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(opened).toHaveLength(2);
  });

  it("does not remember a socket that failed to open on a host that has the path, or on a lost carrier", async () => {
    for (const probe of [async () => 503, async () => 426, async () => { throw new TypeError("offline"); }]) {
      let opens = 0;
      const support = linkSupport(() => { opens += 1; const fake = fakeSocket(); queueMicrotask(() => fake.refuse()); return fake.socket; }, probe, () => true);
      expect(await support.connect("boot")).toEqual({ unavailable: { reason: "lost" } });
      await support.connect("boot");
      expect(opens).toBe(2);
    }
  });

  it("remembers a page answer only while the terminal socket to the same host is up", async () => {
    let opens = 0;
    const support = linkSupport(() => { opens += 1; const fake = fakeSocket(); queueMicrotask(() => fake.refuse()); return fake.socket; }, async () => 200, () => false);
    expect(await support.connect("boot")).toEqual({ unavailable: { reason: "lost" } });
    await support.connect("boot");
    expect(opens).toBe(2);
  });

  it("answers at once when the opener throws or the params cannot be sent", async () => {
    const thrown = socketLink(() => { throw new Error("no carrier"); });
    expect(await thrown.call("thread_list", {})).toMatchObject({ kind: "error", error: { details: { link: { phase: "not_reached" } } } });
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(await link.call("thread_list", cyclic as never)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
  });

  it("sends the params as they were checked, whatever the caller does to them while hello waits", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const params: Record<string, unknown> = { limit: 5 };
    const answer = link.call("thread_list", params as never);
    params["self"] = params;
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: { limit: 5 } } });
    fake.answer({ jsonrpc: "2.0", id: 2, result: { kind: "ok" } });
    expect(await answer).toEqual({ kind: "ok" } as never);
  });

  it("refuses a stream asked of a closed link, an aborted signal or not", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    await link.close();
    const stop = new AbortController();
    stop.abort();
    for (const signal of [undefined, stop.signal]) {
      const thrown = await link.subscribe({ thread: "t", ...(signal ? { signal } : {}) })[Symbol.asyncIterator]().next().catch((caught: unknown) => caught);
      expect((thrown as StreamEndedError).error).toMatchObject({ code: "device_unavailable", details: { reason: "link_closed" } });
    }
  });

  it("answers a call stopped while hello waits at once, and sends it nowhere", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const stop = new AbortController();
    const answer = link.call("thread_list", {}, { signal: stop.signal });
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    stop.abort();
    expect(await answer).toMatchObject({ kind: "error", error: { details: { reason: "aborted", link: { phase: "not_reached" } } } });
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    // the stopped call took no id: the next call is the second request on this socket
    void link.call("thread_list", {});
    expect(await fake.next()).toMatchObject({ id: 2, method: "call" });
  });

  it("refuses an op the host did not offer, or an empty one, without sending it", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const ready = link.hello();
    fake.open();
    await fake.next();
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await ready;
    for (const op of ["install", ""]) expect(await link.call(op, {})).toMatchObject({ kind: "error", error: { code: "unsupported", details: { reason: "op_not_offered" } } });
    void link.call("thread_list", {});
    expect(await fake.next()).toMatchObject({ id: 2, method: "call", params: { op: "thread_list" } });
  });

  it("sends nothing for a stream returned before its subscribe went out", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const values = link.subscribe({ thread: "t" })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    await values.return?.();
    expect(await first).toEqual({ done: true, value: undefined });
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    void link.call("thread_list", {});
    expect(await fake.next()).toMatchObject({ method: "call" });
  });

  it("lets go of its abort listener when a stream ends", async () => {
    let listeners = 0;
    const signal = { aborted: false, addEventListener: () => { listeners += 1; }, removeEventListener: () => { listeners -= 1; } };
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const values = link.subscribe({ thread: "t", signal })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    await fake.next();
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await fake.next();
    await fake.next();
    expect(listeners).toBe(1);
    fake.answer({ jsonrpc: "2.0", method: "end", params: { sub: 2 } });
    expect(await first).toEqual({ done: true, value: undefined });
    expect(listeners).toBe(0);
  });

  it("asks again once the terminal socket to that host is down, though it remembered not offered", async () => {
    let up = true;
    let opens = 0;
    const support = linkSupport(() => { opens += 1; const fake = fakeSocket(); queueMicrotask(() => fake.refuse()); return fake.socket; }, async () => 200, () => up);
    expect(await support.connect("boot")).toEqual({ unavailable: { reason: "not_offered" } });
    up = false;
    expect(await support.connect("boot")).toEqual({ unavailable: { reason: "lost" } });
    expect(opens).toBe(2);
  });

  it("says why a host has no link (101), and tries again next time", async () => {
    let opens = 0;
    const support = linkSupport(() => {
      opens += 1;
      const fake = fakeSocket();
      queueMicrotask(() => {
        fake.open();
        void fake.next().then((hello) => fake.answer({ jsonrpc: "2.0", id: hello["id"], error: { code: 101, message: "x", data: { reason: "not_installed", detail: "/home/u/cli.ts" } } }));
      });
      return fake.socket;
    }, async () => 200, () => true);
    expect(await support.connect("boot")).toEqual({ unavailable: { reason: "not_installed", detail: "/home/u/cli.ts" } });
    await support.connect("boot");
    expect(opens).toBe(2);
  });

  it("answers a call with the host's result, and a stopped call with cancel and aborted", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const ready = link.hello();
    fake.open();
    const hello = await fake.next();
    expect(hello).toEqual({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } });
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await ready;
    const answer = link.call("thread_list", {});
    const call = await fake.next();
    expect(call).toEqual({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } });
    fake.answer({ jsonrpc: "2.0", id: 2, result: { kind: "ok", threads: [] } });
    expect(await answer).toEqual({ kind: "ok", threads: [] } as never);
    const stop = new AbortController();
    const stopped = link.call("thread_list", {}, { signal: stop.signal });
    await fake.next();
    stop.abort();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "cancel", params: { id: 3 } });
    expect(await stopped).toMatchObject({ kind: "error", error: { details: { reason: "aborted", link: { phase: "unanswered" } } } });
  });

  it("cancels the call that was stopped, not another one in flight", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const ready = link.hello();
    fake.open();
    await fake.next();
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await ready;
    const stop = new AbortController();
    const first = link.call("thread_list", {});
    const second = link.call("thread_list", {}, { signal: stop.signal });
    expect((await fake.next())["id"]).toBe(2);
    expect((await fake.next())["id"]).toBe(3);
    stop.abort();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "cancel", params: { id: 3 } });
    fake.answer({ jsonrpc: "2.0", id: 2, result: { kind: "ok" } });
    expect(await first).toEqual({ kind: "ok" } as never);
    expect(await second).toMatchObject({ kind: "error", error: { details: { reason: "aborted" } } });
  });

  it("sends only what the socket takes: no all_scope, and no call whose params are not an object", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    expect(await link.call("thread_list", null)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    const values = link.subscribe({ thread: "t", all_scope: false, replay: true })[Symbol.asyncIterator]();
    void values.next();
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "subscribe", params: { thread: "t", replay: true } });
    await values.return?.();
  });

  it("ends a stream with the host's error whole, so its seq can be resumed after", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const values = link.subscribe({ thread: "t" })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    await fake.next();
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await fake.next();
    await fake.next();
    const error = { code: "device_unavailable", message: "too large", details: { reason: "too_large", seq: 7 } };
    fake.answer({ jsonrpc: "2.0", method: "end", params: { sub: 2, error } });
    const thrown = await first.catch((caught: unknown) => caught);
    expect(thrown).toBeInstanceOf(StreamEndedError);
    expect((thrown as StreamEndedError).error).toEqual(error as never);
  });

  it("tells an app too old for the host from an agent host too old for the link, and refuses after close", async () => {
    const newer = fakeSocket();
    const app = socketLink(() => newer.socket);
    const ready = app.hello();
    newer.open();
    await newer.next();
    newer.answer({ jsonrpc: "2.0", id: 1, result: { ...HELLO, wire: 2 } });
    expect(((await ready.catch((caught: unknown) => caught)) as LinkUnavailableError).why).toEqual({ reason: "app_outdated" });
    const older = fakeSocket();
    const skill = socketLink(() => older.socket);
    const asked = skill.hello();
    older.open();
    await older.next();
    older.answer({ jsonrpc: "2.0", id: 1, error: { code: 101, message: "x", data: { reason: "link_version" } } });
    expect(((await asked.catch((caught: unknown) => caught)) as LinkUnavailableError).why).toEqual({ reason: "link_version" });
    const fine = fakeSocket();
    const closed = socketLink(() => fine.socket);
    const greeted = closed.hello();
    fine.open();
    await fine.next();
    fine.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await greeted;
    await closed.close();
    expect(((await closed.hello().catch((caught: unknown) => caught)) as LinkUnavailableError).error).toMatchObject({ code: "device_unavailable", details: { reason: "link_closed" } });
  });

  it("grants 64 with a subscribe and tops up to 64 once 32 are left", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const values = link.subscribe({ thread: "t" })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    fake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "subscribe", params: { thread: "t" } });
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "credit", params: { sub: 2, n: 64 } });
    fake.answer({ jsonrpc: "2.0", id: 2, result: { sub: 2 } });
    for (let seq = 0; seq < 33; seq += 1) fake.answer({ jsonrpc: "2.0", method: "event", params: { sub: 2, event: { kind: "cursor", seq } } });
    expect(await first).toMatchObject({ done: false, value: { seq: 0 } });
    for (let read = 1; read < 32; read += 1) await values.next();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "credit", params: { sub: 2, n: 32 } });
    await values.return?.();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "cancel", params: { id: 2 } });
  });

  it("routes socketLink with machineId to /ws/fap?machine_id=<id> and keeps local on /ws/fap", async () => {
    const paths: string[] = [];
    const localFake = fakeSocket();
    const localLink = socketLink((path) => { paths.push(path); return localFake.socket; });
    const localReady = localLink.hello();
    localFake.open();
    await localFake.next();
    localFake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await localReady;

    const remoteFake = fakeSocket();
    const remoteLink = socketLink((path) => { paths.push(path); return remoteFake.socket; }, { machineId: "pc-east" });
    const remoteReady = remoteLink.hello();
    remoteFake.open();
    await remoteFake.next();
    remoteFake.answer({ jsonrpc: "2.0", id: 1, result: HELLO });
    await remoteReady;

    expect(paths).toEqual(["/ws/fap", "/ws/fap?machine_id=pc-east"]);
    await localLink.close();
    await remoteLink.close();
  });

  it("probes and caches linkSupport independently per (bootId, machineId)", async () => {
    const openedPaths: string[] = [];
    const probedPaths: (string | undefined)[] = [];
    const support = linkSupport(
      (path) => {
        openedPaths.push(path);
        const fake = fakeSocket();
        if (path === "/ws/fap?machine_id=pc-b") {
          queueMicrotask(() => {
            fake.open();
            void fake.next().then((hello) => fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO }));
          });
        } else {
          queueMicrotask(() => fake.refuse());
        }
        return fake.socket;
      },
      async (path) => {
        probedPaths.push(path);
        return 200;
      },
      () => true,
    );

    expect(await support.connect("boot-1", "pc-a")).toEqual({ unavailable: { reason: "not_offered" } });
    // Cached for (boot-1, pc-a)
    expect(await support.connect("boot-1", "pc-a")).toEqual({ unavailable: { reason: "not_offered" } });
    // Same bootId on another machine (pc-b) probes and connects independently
    const connected = await support.connect("boot-1", "pc-b");
    expect("link" in connected).toBe(true);
    if ("link" in connected) await connected.link.close();

    expect(openedPaths).toEqual(["/ws/fap?machine_id=pc-a", "/ws/fap?machine_id=pc-b"]);
    expect(probedPaths).toEqual(["/ws/fap?machine_id=pc-a"]);
  });

  it("createWebOvisTransport attaches x-herdr-machine: 1 on /api/machines requests only", async () => {
    const seen: { path: string; headers: Headers }[] = [];
    const baseTransport: Transport = {
      kind: "native",
      async fetch(input, init) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        seen.push({ path, headers: new Headers(init?.headers) });
        return Response.json({ ok: true });
      },
      openSocket: () => fakeSocket().socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const webTransport = createWebOvisTransport(baseTransport);
    await webTransport.fetch("/api/fap/handoff-terminal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    await webTransport.fetch("/api/machines?compact=1");
    await webTransport.fetch("/api/machines/pc-2/fap/handoff-terminal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ thread: "t1" }),
    });

    expect(seen[0]?.headers.get("x-herdr-machine")).toBeNull();
    expect(seen[0]?.headers.get("content-type")).toBe("application/json");
    expect(seen[1]?.headers.get("x-herdr-machine")).toBe("1");
    expect(seen[2]?.headers.get("x-herdr-machine")).toBe("1");
    expect(seen[2]?.headers.get("content-type")).toBe("application/json");
  });

  it("aborts linkSupport.connect while hello is unanswered, closing the socket immediately without probing", async () => {
    let closedCount = 0;
    let probeCalls = 0;
    const fake = fakeSocket();
    const rawClose = fake.socket.close.bind(fake.socket);
    fake.socket.close = (...args: Parameters<WebSocketLike["close"]>) => {
      closedCount += 1;
      rawClose(...args);
    };
    const openedPaths: string[] = [];
    const support = linkSupport(
      (path) => {
        openedPaths.push(path);
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => {
        probeCalls += 1;
        return 200;
      },
      () => true,
    );

    const controller = new AbortController();
    const connecting = support.connect("boot-abort", { signal: controller.signal, machineId: "pc-east" });
    const helloFrame = await fake.next();
    expect(helloFrame["method"]).toBe("hello");

    controller.abort();
    const outcome = await connecting;
    expect(outcome).toEqual({ unavailable: { reason: "closed" } });
    expect(closedCount).toBe(1);
    expect(fake.socket.readyState).toBe(3);
    expect(probeCalls).toBe(0);
    expect(openedPaths).toEqual(["/ws/fap?machine_id=pc-east"]);
  });

});
