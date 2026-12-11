import { describe, expect, it } from "bun:test";
import type { Delivered, EventVocabulary } from "../fap-link/link.ts";
import type { FapSocketPath, SocketHello } from "../fap-link/socket.ts";
import {
  FAP_WIRE,
  LinkUnavailableError,
  StreamEndedError,
  createFapLink,
  createFapSupport,
} from "./fap-client.ts";
import type { OvisWebSocketLike } from "./transport.ts";

class FakeSocket implements OvisWebSocketLike {
  readonly CONNECTING = 0 as const;
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readonly CLOSED = 3 as const;
  readyState: number = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | undefined;

  constructor(private readonly onSend?: (frame: Record<string, unknown>, socket: FakeSocket) => void) {}

  open(): void {
    this.readyState = this.OPEN;
    this.onopen?.({});
  }

  receive(frame: object): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    const raw = typeof data === "string" ? data : new TextDecoder().decode(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(parsed);
    this.onSend?.(parsed, this);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === this.CLOSED) return;
    this.readyState = this.CLOSED;
    this.closedWith = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
    this.onclose?.(this.closedWith);
  }
}

function makeHello(vocabularies?: readonly EventVocabulary[]): SocketHello {
  return {
    link: 1,
    wire: FAP_WIRE,
    ops: ["thread_list", "thread_create", "thread_send", "thread_read", "harnesses"],
    access: "operate",
    preset_ceiling: "auto",
    ...(vocabularies !== undefined ? { vocabularies } : {}),
  };
}

describe("createFapLink", () => {
  it("opens /ws/fap for local and /ws/fap?machine_id=<id> for remote machines", async () => {
    const openedPaths: FapSocketPath[] = [];
    const open = (path: FapSocketPath) => {
      openedPaths.push(path);
      const ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
        }
      });
      queueMicrotask(() => ws.open());
      return ws;
    };

    const local = createFapLink(open);
    await local.hello();
    await local.close();

    const explicitLocal = createFapLink(open, { machineId: "local" });
    await explicitLocal.hello();
    await explicitLocal.close();

    const remote = createFapLink(open, { machineId: "pc-east" });
    await remote.hello();
    await remote[Symbol.asyncDispose]();

    expect(openedPaths).toEqual(["/ws/fap", "/ws/fap", "/ws/fap?machine_id=pc-east"]);
  });

  it("prefers vocabulary 2 when host advertises it and falls back to V1 when omitted", async () => {
    const seenSubscribeFrames: Record<string, unknown>[] = [];

    const runWithVocabs = async (vocabularies?: readonly EventVocabulary[]) => {
      const link = createFapLink(() => {
        const ws = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello(vocabularies) });
          } else if (frame["method"] === "subscribe") {
            seenSubscribeFrames.push(frame["params"] as Record<string, unknown>);
            const sub = frame["id"] as number;
            s.receive({ jsonrpc: "2.0", id: sub, result: { sub } });
            s.receive({ jsonrpc: "2.0", method: "event", params: { sub, event: { kind: "cursor", seq: 0 } } });
            s.receive({ jsonrpc: "2.0", method: "end", params: { sub } });
          }
        });
        queueMicrotask(() => ws.open());
        return ws;
      });
      const events: Delivered[] = [];
      for await (const ev of link.subscribe({ thread: "t1" })) events.push(ev);
      expect(events).toEqual([{ kind: "cursor", seq: 0 }]);
      await link.close();
    };

    await runWithVocabs([1, 2]);
    await runWithVocabs([1]);
    await runWithVocabs(undefined);

    expect(seenSubscribeFrames[0]?.["vocabulary"]).toBe(2);
    expect(seenSubscribeFrames[1]?.["vocabulary"]).toBeUndefined();
    expect(seenSubscribeFrames[2]?.["vocabulary"]).toBeUndefined();
  });

  it("enforces 64/32 credit flow control across large streams", async () => {
    const credits: number[] = [];
    const totalEvents = 140;
    const backlog: Delivered[] = [
      { kind: "cursor", seq: 0 },
      ...Array.from({ length: totalEvents - 1 }, (_, i) => ({
        kind: "assistant" as const,
        seq: i + 1,
        turn_id: "turn-1",
        at: "2026-12-11T00:00:00Z",
        text: `chunk-${i + 1}`,
      })),
    ];

    let availableCredit = 0;
    let subId = 0;
    let socketRef: FakeSocket | undefined;

    const flush = () => {
      if (socketRef === undefined) return;
      while (backlog.length > 0 && availableCredit > 0) {
        availableCredit -= 1;
        const event = backlog.shift()!;
        socketRef.receive({ jsonrpc: "2.0", method: "event", params: { sub: subId, event } });
      }
      if (backlog.length === 0) {
        socketRef.receive({ jsonrpc: "2.0", method: "end", params: { sub: subId } });
      }
    };

    const link = createFapLink(() => {
      const ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
        } else if (frame["method"] === "subscribe") {
          subId = frame["id"] as number;
          s.receive({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
        } else if (frame["method"] === "credit") {
          const n = (frame["params"] as { n: number }).n;
          credits.push(n);
          availableCredit += n;
          queueMicrotask(flush);
        }
      });
      socketRef = ws;
      queueMicrotask(() => ws.open());
      return ws;
    });

    const received: Delivered[] = [];
    for await (const ev of link.subscribe({ thread: "many" })) {
      received.push(ev);
    }
    await link.close();

    expect(received.length).toBe(totalEvents);
    expect(credits[0]).toBe(64);
    // Subsequent top-ups refill by 32 whenever remaining credit hits 32.
    expect(credits.slice(1).every((n) => n === 32)).toBe(true);
    expect(credits.length).toBeGreaterThanOrEqual(4);
  });

  it("supports explicit cancel() and rejects stream errors via StreamEndedError", async () => {
    let ws!: FakeSocket;
    let markCallSent: (() => void) | undefined;
    const callSent = new Promise<void>((resolve) => {
      markCallSent = resolve;
    });
    const link = createFapLink(() => {
      ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1]) });
        } else if (frame["method"] === "call") {
          markCallSent?.();
        } else if (frame["method"] === "subscribe") {
          const sub = frame["id"] as number;
          s.receive({ jsonrpc: "2.0", id: sub, result: { sub } });
          s.receive({
            jsonrpc: "2.0",
            method: "end",
            params: { sub, error: { code: "cursor_stale", message: "Cursor expired", details: { seq: 42 } } },
          });
        }
      });
      queueMicrotask(() => ws.open());
      return ws;
    });

    await link.hello();
    // Call an op that stays pending, then cancel by id once the call frame has been sent (id 1 was hello, id 2 is this call).
    const pendingCall = link.call("thread_list", {});
    await callSent;
    link.cancel(2);
    const callRes = await pendingCall;
    expect(callRes.kind).toBe("error");
    expect(ws.sent.some((f) => f["method"] === "cancel" && (f["params"] as { id: number }).id === 2)).toBe(true);

    // Subscribe and expect StreamEndedError carrying full FapError.
    let caught: unknown;
    try {
      for await (const _ of link.subscribe({ thread: "stale" })) {
        // empty
      }
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StreamEndedError);
    expect((caught as StreamEndedError).error.code).toBe("cursor_stale");
    await link.close();
  });

  it("refuses outdated wire version with LinkUnavailableError", async () => {
    const link = createFapLink(() => {
      const ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: { ...makeHello(), wire: FAP_WIRE + 1 } });
        }
      });
      queueMicrotask(() => ws.open());
      return ws;
    });

    await expect(link.hello()).rejects.toBeInstanceOf(LinkUnavailableError);
    await link.close();
  });
});

describe("createFapSupport", () => {
  it("remembers not_offered per bootId while connected and re-probes after boot change or disconnect", async () => {
    let opens = 0;
    let probes = 0;
    let connected = true;
    let allowOpen = false;

    const support = createFapSupport(
      () => {
        opens += 1;
        const ws = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
          }
        });
        queueMicrotask(() => {
          if (allowOpen) ws.open();
          else ws.close(1006, "No upgrade");
        });
        return ws;
      },
      async () => {
        probes += 1;
        return 200;
      },
      () => connected,
    );

    const first = await support.connect("boot-1");
    expect("unavailable" in first && first.unavailable.reason).toBe("not_offered");
    expect(opens).toBe(1);
    expect(probes).toBe(1);

    // Cached for same bootId while connected -> no second socket open or probe.
    const second = await support.connect("boot-1");
    expect("unavailable" in second && second.unavailable.reason).toBe("not_offered");
    expect(opens).toBe(1);
    expect(probes).toBe(1);

    // New bootId probes again and succeeds when host upgraded.
    allowOpen = true;
    const upgraded = await support.connect("boot-2");
    expect("link" in upgraded).toBe(true);
    if ("link" in upgraded) await upgraded.link.close();

    // Disconnecting drops cached not_offered for boot-1.
    connected = false;
    const reconnected = await support.connect("boot-1");
    expect("link" in reconnected).toBe(true);
    if ("link" in reconnected) await reconnected.link.close();
  });
});
