import { describe, expect, it } from "bun:test";
import type { WebSocketLike } from "../transport.ts";
import { LinkUnavailableError, socketLink } from "./link.ts";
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
    const support = linkSupport(() => { const fake = fakeSocket(); opened.push(fake); queueMicrotask(() => fake.refuse()); return fake.socket; });
    expect(await support.connect("boot-a")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(await support.connect("boot-a")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(opened).toHaveLength(1);
    expect(await support.connect("boot-b")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(opened).toHaveLength(2);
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
    });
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

  it("asks for an app update when the host speaks a newer wire", async () => {
    const fake = fakeSocket();
    const link = socketLink(() => fake.socket);
    const ready = link.hello();
    fake.open();
    await fake.next();
    fake.answer({ jsonrpc: "2.0", id: 1, result: { ...HELLO, wire: 2 } });
    await expect(ready).rejects.toBeInstanceOf(LinkUnavailableError);
  });
});
