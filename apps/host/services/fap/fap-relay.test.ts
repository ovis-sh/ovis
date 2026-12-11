import { describe, expect, it } from "bun:test";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import {
  createFapRelay,
  FapRelayError,
  fapRelayRefusal,
  FapRelayStallClock,
  fapRelayUrl,
  fapUpstreamCloseCode,
  type UpstreamWebSocket,
} from "./fap-relay.ts";
import type { OwnedSocket } from "./session.ts";

class FakeUpstreamSocket implements UpstreamWebSocket {
  readyState = 0; // CONNECTING
  bufferedAmount = 0;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | undefined;
  private readonly listeners = new Map<string, Set<{ fn: (event: unknown) => void; once: boolean }>>();

  addEventListener(type: "open" | "error" | "close" | "message", listener: (event: unknown) => void, options?: { once?: boolean }): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add({ fn: listener, once: options?.once === true });
  }

  emit(type: "open" | "error" | "close" | "message", event: unknown = {}): void {
    if (type === "open") this.readyState = 1;
    if (type === "close") this.readyState = 3;
    const set = this.listeners.get(type);
    if (set === undefined) return;
    for (const entry of [...set]) {
      if (entry.once) set.delete(entry);
      entry.fn(event);
    }
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = {
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    };
  }
}

function fakeClient(buffered = () => 0, sendResult?: (raw: string) => number) {
  const received: string[] = [];
  let closedWith: { code?: number; reason?: string } | undefined;
  const socket: OwnedSocket = {
    send(raw) {
      if (sendResult !== undefined) return sendResult(raw);
      received.push(raw);
      return raw.length;
    },
    getBufferedAmount: buffered,
    close(code, reason) {
      closedWith = {
        ...(code === undefined ? {} : { code }),
        ...(reason === undefined ? {} : { reason }),
      };
    },
  };
  return { socket, received, closedWith: () => closedWith };
}

describe("FapRelay target validation and URL resolution", () => {
  it("refuses disconnected, hc-only proxy, fapUnsupported, and local machines", () => {
    expect(fapRelayRefusal(undefined)).toMatchObject({ status: 502, code: "disconnected" });
    expect(fapRelayRefusal(null)).toMatchObject({ status: 502, code: "disconnected" });
    expect(fapRelayRefusal({ url: "http://127.0.0.1:4100", token: "t", kind: "hc" })).toMatchObject({ status: 400, code: "unsupported" });
    expect(fapRelayRefusal({ url: "http://127.0.0.1:4100", token: "t", kind: "ssh", fapUnsupported: true })).toMatchObject({ status: 400, code: "unsupported" });
    expect(fapRelayRefusal({ url: "http://127.0.0.1:4100", token: "t", kind: "local" })).toMatchObject({ status: 400, code: "unsupported" });
    expect(fapRelayRefusal({ url: "http://127.0.0.1:4100", token: "t", kind: "ssh" })).toBeNull();
    expect(fapRelayRefusal({ url: "https://pc.ts.net", token: "t", kind: "address", localFiles: false })).toBeNull();

    expect(() => createFapRelay({ url: "http://127.0.0.1:4100", token: "t", kind: "hc" })).toThrow(FapRelayError);
    expect(() => createFapRelay({ url: "http://127.0.0.1:4100", token: "t", fapUnsupported: true })).toThrow(FapRelayError);
  });

  it("converts http/https/ws/wss base URLs to /ws/fap with optional read mode", () => {
    expect(fapRelayUrl("http://127.0.0.1:4123")).toBe("ws://127.0.0.1:4123/ws/fap");
    expect(fapRelayUrl("https://pc.tail.ts.net/base/")).toBe("wss://pc.tail.ts.net/base/ws/fap");
    expect(fapRelayUrl("https://pc.tail.ts.net", true)).toBe("wss://pc.tail.ts.net/ws/fap?mode=read");
    expect(fapRelayUrl("ws://127.0.0.1:9999/", true)).toBe("ws://127.0.0.1:9999/ws/fap?mode=read");
    expect(() => fapRelayUrl("ftp://example.com")).toThrow(FapRelayError);
  });
});

describe("FapRelay bidirectional bridging, read-only enforcement, stall detection, and teardown", () => {
  it("opens authenticated upstream WS, flushes early upstream frames on bind, and bridges frames both ways", async () => {
    const seen: { url: string; token: string }[] = [];
    const upstream = new FakeUpstreamSocket();
    const relay = createFapRelay(
      { url: "https://remote.example:17421", token: "secret-tok", kind: "address" },
      {
        openSocket: (url, token) => {
          seen.push({ url, token });
          return upstream;
        },
        tickMs: 60_000,
      },
    );

    expect(seen).toEqual([{ url: "wss://remote.example:17421/ws/fap", token: "secret-tok" }]);
    upstream.emit("open");
    await relay.ready;

    // Upstream frame arriving before bind is buffered and flushed on bind.
    upstream.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { wire: 1 } }) });
    const client = fakeClient();
    relay.bind(client.socket);
    expect(client.received).toEqual([JSON.stringify({ jsonrpc: "2.0", id: 1, result: { wire: 1 } })]);

    // Browser -> upstream forwarding.
    const req = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } });
    relay.message(req);
    expect(upstream.sent).toEqual([req]);

    // Upstream -> browser forwarding.
    const res = JSON.stringify({ jsonrpc: "2.0", id: 2, result: { kind: "ok", threads: [] } });
    upstream.emit("message", { data: res });
    expect(client.received[1]).toBe(res);

    relay.close(1000, "done");
    expect(upstream.closedWith).toEqual({ code: 1000, reason: "done" });
    expect(client.closedWith()).toEqual({ code: 1000, reason: "done" });
  });

  it("enforces read-only mode in URL, hello reply filtering, and local call refusal", async () => {
    let openedUrl = "";
    const upstream = new FakeUpstreamSocket();
    const relay = createFapRelay(
      { url: "http://127.0.0.1:4123", token: "tok", kind: "ssh" },
      {
        readOnly: true,
        openSocket: (url) => {
          openedUrl = url;
          return upstream;
        },
        tickMs: 60_000,
      },
    );
    expect(openedUrl).toBe("ws://127.0.0.1:4123/ws/fap?mode=read");
    upstream.emit("open");
    await relay.ready;

    const client = fakeClient();
    relay.bind(client.socket);

    const helloReq = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } });
    relay.message(helloReq);
    expect(upstream.sent).toEqual([helloReq]);

    // Even if an older remote responds with operate + write ops, the relay caps access to "read" and ops to READ_OFFERED.
    upstream.emit("message", {
      data: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { link: 1, wire: 1, access: "operate", ops: ["thread_list", "thread_read", "harnesses", "models", "thread_send"] },
      }),
    });
    expect(JSON.parse(client.received[0]!)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { link: 1, wire: 1, access: "read", ops: ["thread_list", "thread_read", "harnesses"] },
    });

    // Mutating or disallowed ops are refused locally with 102 and never forwarded upstream.
    relay.message(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t1" } } }));
    relay.message(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "call", params: { op: "models", params: {} } }));
    expect(upstream.sent).toHaveLength(1);
    expect(JSON.parse(client.received[1]!)).toMatchObject({ id: 2, error: { code: 102, data: { op: "thread_send" } } });
    expect(JSON.parse(client.received[2]!)).toMatchObject({ id: 3, error: { code: 102, data: { op: "models" } } });

    // Allowed read op and subscribe pass through to upstream.
    const readReq = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "call", params: { op: "thread_read", params: { thread: "t1" } } });
    const subReq = JSON.stringify({ jsonrpc: "2.0", id: 5, method: "subscribe", params: { thread: "t1" } });
    relay.message(readReq);
    relay.message(subReq);
    expect(upstream.sent).toEqual([helloReq, readReq, subReq]);

    relay.close();
  });

  it("closes with 4008 on stall, preserves upstream 4008, maps other upstream closes to 1012, and honors trackDisconnect", async () => {
    const clock = new FapRelayStallClock(100, 1000, 500);
    expect(clock.sample(50, 0)).toBe(0);
    expect(clock.sample(200, 100)).toBe(0);
    expect(clock.sample(200, 599)).toBe(0);
    expect(clock.sample(200, 600)).toBe(OUTPUT_STALLED_CLOSE_CODE);
    expect(clock.sample(1001, 0)).toBe(OUTPUT_STALLED_CLOSE_CODE);
    expect(fapUpstreamCloseCode(OUTPUT_STALLED_CLOSE_CODE)).toBe(OUTPUT_STALLED_CLOSE_CODE);
    expect(fapUpstreamCloseCode(1006)).toBe(1012);

    // Stall during tick tears down both sides with 4008.
    let now = 1000;
    let clientBuffered = 0;
    let untracked = false;
    const upstream = new FakeUpstreamSocket();
    const relay = createFapRelay(
      { url: "http://127.0.0.1:4123", token: "tok", kind: "relay" },
      {
        openSocket: () => upstream,
        highBytes: 100,
        hardBytes: 1000,
        stallMs: 500,
        tickMs: 60_000,
        now: () => now,
        trackDisconnect: () => () => { untracked = true; },
      },
    );
    upstream.emit("open");
    await relay.ready;
    const client = fakeClient(() => clientBuffered);
    relay.bind(client.socket);

    clientBuffered = 200;
    relay.tick(now);
    expect(client.closedWith()).toBeUndefined();
    now += 500;
    relay.tick(now);
    expect(client.closedWith()).toMatchObject({ code: OUTPUT_STALLED_CLOSE_CODE });
    expect(upstream.closedWith).toMatchObject({ code: OUTPUT_STALLED_CLOSE_CODE });
    expect(untracked).toBe(true);

    // Disconnect hook closes with 1012.
    let fireDisconnect: (() => void) | undefined;
    const upstream2 = new FakeUpstreamSocket();
    const relay2 = createFapRelay(
      { url: "http://127.0.0.1:4123", token: "tok", kind: "ssh" },
      {
        openSocket: () => upstream2,
        tickMs: 60_000,
        trackDisconnect: (cb) => {
          fireDisconnect = cb;
          return () => {};
        },
      },
    );
    upstream2.emit("open");
    await relay2.ready;
    const client2 = fakeClient();
    relay2.bind(client2.socket);
    fireDisconnect?.();
    expect(client2.closedWith()).toEqual({ code: 1012, reason: "PC disconnected" });
  });

  it("closes 1002 on binary frames from browser and tears down cleanly when upstream closes", async () => {
    const upstream = new FakeUpstreamSocket();
    const relay = createFapRelay(
      { url: "http://127.0.0.1:4123", token: "tok", kind: "ssh" },
      { openSocket: () => upstream, tickMs: 60_000 },
    );
    upstream.emit("open");
    await relay.ready;
    const client = fakeClient();
    relay.bind(client.socket);

    relay.message(Buffer.from("not text"));
    expect(client.closedWith()).toMatchObject({ code: 1002 });

    // Upstream close maps normal/abnormal close to 1012 and preserves 4008.
    const upstream2 = new FakeUpstreamSocket();
    const relay2 = createFapRelay(
      { url: "http://127.0.0.1:4123", token: "tok", kind: "ssh" },
      { openSocket: () => upstream2, tickMs: 60_000 },
    );
    upstream2.emit("open");
    await relay2.ready;
    const client2 = fakeClient();
    relay2.bind(client2.socket);
    upstream2.emit("close", { code: 4008, reason: "stalled" });
    expect(client2.closedWith()).toEqual({ code: 4008, reason: "stalled" });
  });
});
