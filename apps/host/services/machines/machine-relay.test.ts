import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { MachineRelay, RelayReceiptIds, RelayStallClock, upstreamCloseCode } from "./machine-relay.ts";
import type { MachineManager } from "./machines.ts";
import { OUTPUT_HARD_BYTES, OUTPUT_HIGH_BYTES, OUTPUT_STALL_MS } from "../../terminal/output-window.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import { agentRowTokens, snapshotWithoutHiddenTokens } from "../../herdr-host/herdr-sidebar.ts";
import { RECEIPT_RESUME_ID } from "../../../../packages/protocol/receipt-resume.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { reaches, type VouchedFeature } from "../../../../packages/protocol/hop-marks.ts";

function run(clock: RelayStallClock, buffered: (at: number) => number, from: number, until: number): number {
  for (let at = from; at <= until; at += 100) {
    const code = clock.sample(buffered(at), at);
    if (code) return code;
  }
  return 0;
}

describe("RelayStallClock", () => {
  test("a few KB queued below the high-water mark for 3 s does not close", () => {
    expect(run(new RelayStallClock(), () => 8 * 1024, 0, 3000)).toBe(0);
    expect(run(new RelayStallClock(), () => OUTPUT_HIGH_BYTES - 1, 0, 3000)).toBe(0);
  });

  test("a stall at the high-water mark for 2 s closes with the explicit 4008, never a reconnect code", () => {
    const clock = new RelayStallClock();
    expect(clock.sample(OUTPUT_HIGH_BYTES, 0)).toBe(0);
    expect(clock.sample(OUTPUT_HIGH_BYTES + 1, OUTPUT_STALL_MS - 1)).toBe(0);
    expect(clock.sample(OUTPUT_HIGH_BYTES + 1, OUTPUT_STALL_MS)).toBe(OUTPUT_STALLED_CLOSE_CODE);
  });

  test("like this PC's rule, one sample below the high-water mark clears the clock", () => {
    const clock = new RelayStallClock();
    expect(clock.sample(OUTPUT_HIGH_BYTES, 0)).toBe(0);
    expect(clock.sample(OUTPUT_HIGH_BYTES - 1, 100)).toBe(0);
    expect(clock.sample(OUTPUT_HIGH_BYTES, 200)).toBe(0);
    expect(clock.sample(OUTPUT_HIGH_BYTES, 200 + OUTPUT_STALL_MS - 1)).toBe(0);
    expect(clock.sample(OUTPUT_HIGH_BYTES, 200 + OUTPUT_STALL_MS)).toBe(OUTPUT_STALLED_CLOSE_CODE);
  });

  test("buffering past the hard budget still closes at once as an overflow", () => {
    expect(new RelayStallClock().sample(OUTPUT_HARD_BYTES + 1, 0)).toBe(OUTPUT_STALLED_CLOSE_CODE);
  });
});

describe("upstreamCloseCode", () => {
  test("passes an upstream 4008 through unchanged and maps other ends to 1012", () => {
    expect(upstreamCloseCode(OUTPUT_STALLED_CLOSE_CODE)).toBe(OUTPUT_STALLED_CLOSE_CODE);
    expect(upstreamCloseCode(1006)).toBe(1012);
    expect(upstreamCloseCode(1000)).toBe(1012);
  });
});

describe("MachineRelay receipt isolation", () => {
  test("receipt IDs survive reconnects only within their server, PC, device and browser scope", () => {
    const ids = new RelayReceiptIds(), browser = crypto.randomUUID();
    const owner = ids.scope("pc-a", "device-a", browser)!;
    expect(owner).toMatch(RECEIPT_RESUME_ID);
    expect(owner).not.toBe(browser);
    expect(ids.scope("pc-a", "device-a", browser)).toBe(owner);
    expect(ids.scope("pc-b", "device-a", browser)).not.toBe(owner);
    expect(ids.scope("pc-a", "device-b", browser)).not.toBe(owner);
    expect(ids.scope("pc-a", undefined, browser)).not.toBe(owner);
    expect(ids.scope("pc-a", "device-a", crypto.randomUUID())).not.toBe(owner);
    expect(new RelayReceiptIds().scope("pc-a", "device-a", browser)).not.toBe(owner);
    expect(ids.scope("pc-a", "device-a", "not-a-uuid")).toBeUndefined();
    expect(ids.scope("pc-a", "device-a", "x".repeat(4096))).toBeUndefined();
    expect(ids.scope("pc-a", "device-a", browser.toUpperCase())).toBeUndefined();
    expect(ids.scope("pc-a", "device-a", "12345678-1234-1234-8234-123456789abc")).toBeUndefined();
  });

  for (const readOnly of [false, true]) for (const scoped of [false, true]) {
    test(`only forwards scoped receipt IDs for interact clients (observe=${readOnly}, scoped=${scoped})`, async () => {
      const received: Record<string, unknown>[] = [];
      let resolve!: () => void;
      const delivered = new Promise<void>((done) => { resolve = done; });
      const upstream = Bun.serve({
        port: 0, hostname: "127.0.0.1",
        fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
        websocket: {
          message(_socket, raw) {
            const message = JSON.parse(String(raw));
            if (message.type !== "attach") return;
            received.push(message);
            if (received.length === 6) resolve();
          },
        },
      });
      const manager = {
        endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "shared-bridge-token" }),
        trackTerminal: () => () => {},
      } as unknown as MachineManager;
      const ids = new RelayReceiptIds();
      const relay = new MachineRelay(manager, "pc", readOnly, (snapshot) => snapshot,
        scoped ? (browser) => ids.scope("pc", "device", browser) : undefined);
      try {
        await relay.ready;
        const attach = { type: "attach", pane_id: "p", cols: 93, rows: 37, flow_control: "ack", keep_size: true };
        const withResume = { ...attach, receipt_resume_id: "12345678-1234-4234-8234-123456789abc" };
        relay.message(JSON.stringify(withResume));
        relay.message(Buffer.from(JSON.stringify(withResume)));
        for (const invalid of ["not-a-uuid", "x".repeat(4096), 123, null]) {
          relay.message(JSON.stringify({ ...attach, receipt_resume_id: invalid }));
        }
        await delivered;
        const expected = scoped && !readOnly ? { ...attach, receipt_resume_id: ids.scope("pc", "device", withResume.receipt_resume_id) } : attach;
        expect(received).toEqual([expected, expected, attach, attach, attach, attach]);
        expect(received.every((message) => message.receipt_resume_id !== withResume.receipt_resume_id)).toBe(true);
      } finally {
        relay.close();
        await upstream.stop(true);
      }
    });
  }
});

describe("MachineRelay stall timer", () => {
  let upstream: Server<undefined>;
  beforeAll(() => {
    upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { message() {} },
    });
  });
  afterAll(async () => { await upstream.stop(true); });

  async function relayWithQueue(buffered: number) {
    const manager = {
      endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }),
      trackTerminal: () => () => {},
    } as unknown as MachineManager;
    const relay = new MachineRelay(manager, "pc", false, (snapshot) => snapshot);
    await relay.ready;
    const closes: number[] = [];
    const client = {
      getBufferedAmount: () => buffered,
      send: () => 1,
      close: (code: number) => { closes.push(code); },
    } as unknown as ServerWebSocket<unknown>;
    relay.bind(client);
    return { relay, closes };
  }

  test("a few KB queued at the phone for 3 s does not close the relay", async () => {
    const { relay, closes } = await relayWithQueue(8 * 1024);
    for (let at = 0; at <= 3000; at += 100) relay.tick(at);
    expect(closes).toEqual([]);
    relay.close();
  });

  test("the high-water mark queued at the phone for the stall window closes with 4008", async () => {
    const { relay, closes } = await relayWithQueue(OUTPUT_HIGH_BYTES);
    for (let at = 0; at < OUTPUT_STALL_MS; at += 100) relay.tick(at);
    expect(closes).toEqual([]);
    relay.tick(OUTPUT_STALL_MS);
    expect(closes).toEqual([OUTPUT_STALLED_CLOSE_CODE]);
  });
});

describe("MachineRelay stall timer behind a large frame (#2573)", () => {
  test("output queued at the phone behind a large snapshot still draining is no stall, and is one once that has crossed", async () => {
    const upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { message() {} },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    const relay = new MachineRelay(manager, "pc", false, (snapshot) => snapshot);
    try {
      await relay.ready;
      let large = 1_200_000;
      const closes: number[] = [];
      relay.bind({ getBufferedAmount: () => OUTPUT_HIGH_BYTES, large: () => large, send: () => 1, close: (code?: number) => { closes.push(code ?? 0); } });
      for (let at = 0; at <= 40_000; at += 100) relay.tick(at);
      expect(closes).toEqual([]);
      large = 0;
      for (let at = 40_100; at < 40_100 + OUTPUT_STALL_MS; at += 100) relay.tick(at);
      expect(closes).toEqual([]);
      relay.tick(40_100 + OUTPUT_STALL_MS);
      expect(closes).toEqual([OUTPUT_STALLED_CLOSE_CODE]);
    } finally {
      relay.close();
      await upstream.stop(true);
    }
  });

  test("tells a watch-only browser a PC's features without its upload folder, and a driving one with it (#2771)", async () => {
    const features = JSON.stringify({ type: "features", features: ["submit"], connection: "c1", paste_dir: "/srv/uploads" });
    const upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { open(socket) { socket.send(features); }, message() {} },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    try {
      for (const readOnly of [true, false]) {
        const relay = new MachineRelay(manager, "pc", readOnly, (read: SessionSnapshot) => read);
        const told = Promise.withResolvers<string>();
        const deadline = setTimeout(() => told.reject(new Error("timed out waiting for the relayed features")), 5_000);
        try {
          await relay.ready;
          relay.bind({ getBufferedAmount: () => 0, send: (raw: string) => { told.resolve(raw); return raw.length; }, close: () => {} } as unknown as ServerWebSocket<unknown>);
          const frame = await told.promise;
          if (readOnly) expect(JSON.parse(frame)).toEqual({ type: "features", features: ["submit"], connection: "c1" });
          else expect(frame).toBe(features);
        } finally {
          clearTimeout(deadline);
          relay.close();
        }
      }
    } finally {
      await upstream.stop(true);
    }
  });
});

describe("MachineRelay snapshot frames", () => {
  test("tells the browser a PC's snapshot without the token values this server's rows hide, and every other frame as it came (#2160)", async () => {
    const snapshot = { workspaces: [], tabs: [], panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "t1", agent: "claude", tokens: { quota: "off · private", eta: "soon" } }], agents: [] };
    const output = JSON.stringify({ type: "pty-data", pane_id: "w1:p1", data: "off · private" });
    const upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { open(socket) { socket.send(JSON.stringify({ type: "snapshot", snapshot, features: [] })); socket.send(output); socket.send(JSON.stringify({ snapshot, type: "snapshot" })); }, message() {} },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    const rows = agentRowTokens(Bun.TOML.parse(`[ui.sidebar.agents]\nrows = [[{ token = "$quota", rules = [{ starts_with = "off", hide = true }] }, "$eta"]]`));
    const relay = new MachineRelay(manager, "pc", true, (read: SessionSnapshot) => snapshotWithoutHiddenTokens(rows, read));
    const sent: string[] = [];
    const both = Promise.withResolvers<void>();
    const deadline = setTimeout(() => both.reject(new Error("timed out waiting for the relayed frames")), 5_000);
    try {
      await relay.ready;
      relay.bind({ getBufferedAmount: () => 0, send: (raw: string) => { sent.push(raw); if (sent.length === 3) both.resolve(); return raw.length; }, close: () => {} } as unknown as ServerWebSocket<unknown>);
      if (sent.length >= 3) both.resolve();
      await both.promise;
      const told = JSON.parse(sent[0]!) as { type: string; snapshot: { panes: { tokens: unknown }[] } };
      expect(told.type).toBe("snapshot");
      expect(told.snapshot.panes[0]!.tokens).toEqual({ eta: "soon" });
      expect(sent[1]).toBe(output);
      expect((JSON.parse(sent[2]!) as { snapshot: { panes: { tokens: unknown }[] } }).snapshot.panes[0]!.tokens).toEqual({ eta: "soon" });
    } finally {
      clearTimeout(deadline);
      relay.close();
      await upstream.stop(true);
    }
  });
  test("tells the browser no snapshot whose lists it cannot read for hidden tokens, and keeps the connection", async () => {
    const unreadable = [{ panes: [{ pane_id: "w1:p1", tokens: { quota: "off · private" } }] }, { panes: [null], agents: [], tokens: {} }, null];
    const last = JSON.stringify({ type: "pong" });
    const upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { open(socket) { for (const snapshot of unreadable) socket.send(JSON.stringify({ type: "snapshot", snapshot, tokens: true })); socket.send(last); }, message() {} },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    const rows = agentRowTokens(Bun.TOML.parse(`[ui.sidebar.agents]\nrows = [[{ token = "$quota", rules = [{ starts_with = "off", hide = true }] }]]`));
    const relay = new MachineRelay(manager, "pc", true, (read: SessionSnapshot) => snapshotWithoutHiddenTokens(rows, read));
    const frames: string[] = [];
    const closes: number[] = [];
    const done = Promise.withResolvers<void>();
    const deadline = setTimeout(() => done.reject(new Error("timed out waiting for the relayed frames")), 5_000);
    try {
      await relay.ready;
      relay.bind({ getBufferedAmount: () => 0, send: (raw: string) => { frames.push(raw); if (raw === last) done.resolve(); return raw.length; }, close: (code?: number) => { closes.push(code ?? 0); } } as unknown as ServerWebSocket<unknown>);
      if (frames.includes(last)) done.resolve();
      await done.promise;
      expect(frames).toEqual([last]);
      expect(closes).toEqual([]);
    } finally {
      clearTimeout(deadline);
      relay.close();
      await upstream.stop(true);
    }
  });
  test("keeps every connection from a PC's agent tabs from before the browser's removal: not told of them, nor let take one", async () => {
    const features = JSON.stringify({ type: "features", features: ["submit", "server-browser", "browser-control"], connection: "c1" });
    const held = JSON.stringify({ type: "browser-control", tab: "T1", holder: "other" });
    const snapshot = JSON.stringify({ type: "snapshot", snapshot: { workspaces: [], tabs: [], panes: [], agents: [] }, features: ["submit", "browser-control"], connection: "c1" });
    const last = JSON.stringify({ type: "pong" });
    const reached: string[] = [];
    let heard = (_raw: string) => {};
    const upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { open(socket) { socket.send(features); socket.send(held); socket.send(snapshot); socket.send(last); }, message(_socket, raw) { reached.push(String(raw)); heard(String(raw)); } },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    const relay = new MachineRelay(manager, "pc", false, (read: SessionSnapshot) => read);
    const frames: string[] = [];
    const done = Promise.withResolvers<void>();
    const deadline = setTimeout(() => done.reject(new Error("timed out waiting for the relayed frames")), 5_000);
    try {
      await relay.ready;
      relay.bind({ getBufferedAmount: () => 0, send: (raw: string) => { frames.push(raw); if (raw === last) done.resolve(); return raw.length; }, close: () => {} } as unknown as ServerWebSocket<unknown>);
      await done.promise;
      expect(frames.map((frame) => JSON.parse(frame))).toEqual([{ type: "features", features: ["submit", "server-browser"], connection: "c1" }, { ...JSON.parse(snapshot), features: ["submit"] }, JSON.parse(last)]);
      frames.length = 0;
      relay.message(JSON.stringify({ type: "browser-control", tab: "T1", action: "take" }));
      relay.message(JSON.stringify({ type: "browser-input", tab: "T1", input: { kind: "copy" } }));
      // a frame after them reaches that PC once they would have
      const after = JSON.stringify({ type: "ping" });
      const passed = new Promise<void>((arrived) => { heard = (raw) => { if (raw === after) arrived(); }; });
      relay.message(after);
      await passed;
      expect(reached.some((raw) => raw.includes('"browser-'))).toBe(false);
      expect(frames.map((frame) => JSON.parse(frame).code)).toEqual(["browser_refused", "browser_refused"]);
    } finally {
      clearTimeout(deadline);
      relay.close();
      await upstream.stop(true);
    }
  });
});

/** What a browser one forwarding PC away is told by `forward` of a PC that lists `features`, read by the client's rule. */
async function readThrough(forward: (raw: string) => Promise<string>, features: string[], feature: VouchedFeature = "input-ledger"): Promise<{ features: boolean; snapshot: boolean }> {
  const told = await Promise.all([
    forward(JSON.stringify({ type: "features", features, connection: "c1" })),
    forward(JSON.stringify({ type: "snapshot", snapshot: { workspaces: [], tabs: [], panes: [], agents: [] }, features, connection: "c1" })),
  ]);
  const [first, snapshot] = told.map((raw) => reaches(JSON.parse(raw) as Parameters<typeof reaches>[0], feature, 1));
  return { features: first!, snapshot: snapshot! };
}

/** The frame as today's MachineRelay tells it. */
async function newForwarder(raw: string): Promise<string> {
  const upstream = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
    websocket: { open(socket) { socket.send(raw); }, message() {} },
  });
  const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
  const relay = new MachineRelay(manager, "pc", false, (read: SessionSnapshot) => read);
  const told = Promise.withResolvers<string>();
  const deadline = setTimeout(() => told.reject(new Error("timed out waiting for the relayed frame")), 5_000);
  try {
    await relay.ready;
    relay.bind({ getBufferedAmount: () => 0, send: (sent: string) => { told.resolve(sent); return sent.length; }, close: () => {} });
    return await told.promise;
  } finally {
    clearTimeout(deadline);
    relay.close();
    await upstream.stop(true);
  }
}

/** A forwarding PC from before the input ledger: it tells these frames as they came. */
const oldForwarder = (raw: string): Promise<string> => Promise.resolve(raw);

describe("MachineRelay input-ledger hop rule", () => {
  test("a PC's own browser reads the ledger it lists, with no forwarder between", () => {
    expect(reaches({ features: ["submit", "input-ledger"] }, "input-ledger", 0)).toBe(true);
    expect(reaches({ features: ["submit"] }, "input-ledger", 0)).toBe(false);
  });

  test("new forwarder, new PC: the ledger reaches the browser", async () => {
    expect(await readThrough(newForwarder, ["submit", "input-ledger"])).toEqual({ features: true, snapshot: true });
  });

  test("old forwarder, new PC: the PC's own word is not taken through a hop that never vouched for it", async () => {
    expect(await readThrough(oldForwarder, ["submit", "input-ledger"])).toEqual({ features: false, snapshot: false });
  });

  test("new forwarder, old PC: nothing to vouch for", async () => {
    expect(await readThrough(newForwarder, ["submit"])).toEqual({ features: false, snapshot: false });
  });
});

describe("MachineRelay typing-lease frames", () => {
  test("once its browser went away, passes on no grant until the browser asks again: one the browser never saw is given back, the ones it holds run out (r3 #7)", async () => {
    /** what each side was told, and a wait for the next of either */
    const upstreamHeard: unknown[] = [];
    const browserHeard: unknown[] = [];
    let heard = Promise.withResolvers<void>();
    const note = (list: unknown[], raw: string) => { list.push(JSON.parse(raw)); heard.resolve(); heard = Promise.withResolvers<void>(); };
    const until = async (check: () => boolean) => { while (!check()) await heard.promise; };
    let socket!: { send(raw: string): void };
    const opened = Promise.withResolvers<void>();
    const upstream = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response("no", { status: 400 }); },
      websocket: { open(open) { socket = open; opened.resolve(); }, message(_socket, raw) { note(upstreamHeard, String(raw)); } },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${upstream.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    const relay = new MachineRelay(manager, "pc", false, (read: SessionSnapshot) => read);
    const grant = (pane: string, seq: number) => JSON.stringify({ type: "lease-grant", pane_id: pane, seq, ttl_ms: 1_500 });
    try {
      await relay.ready;
      await opened.promise;
      relay.bind({ getBufferedAmount: () => 0, send: (sent: string) => { note(browserHeard, sent); return sent.length; }, close: () => {} });
      socket.send(grant("p", 4));
      await until(() => browserHeard.length === 1);
      relay.retireLeases();
      // a grant the browser never saw, and a renewal of the one it holds, both in flight at the suspension
      socket.send(grant("q", 7));
      socket.send(grant("p", 4));
      await until(() => upstreamHeard.length === 1);
      relay.message(JSON.stringify({ type: "lease-request", pane_id: "q", id: 2 }));
      await until(() => upstreamHeard.length === 2);
      socket.send(grant("q", 8));
      await until(() => browserHeard.length === 2);
      expect(upstreamHeard).toEqual([{ type: "lease-release", pane_id: "q", seq: 7 }, { type: "lease-request", pane_id: "q", id: 2 }]);
      expect(browserHeard).toEqual([JSON.parse(grant("p", 4)), JSON.parse(grant("q", 8))]);
    } finally {
      relay.close();
      await upstream.stop(true);
    }
  });
});

describe("MachineRelay typing-lease hop rule", () => {
  test("new forwarder, new PC: the lease reaches the browser, and each feature counts its own marks", async () => {
    expect(await readThrough(newForwarder, ["input-ledger", "typing-lease"], "typing-lease")).toEqual({ features: true, snapshot: true });
    expect(await readThrough(newForwarder, ["input-ledger", "typing-lease"], "input-ledger")).toEqual({ features: true, snapshot: true });
  });

  test("old forwarder, new PC: unsupported", async () => {
    expect(await readThrough(oldForwarder, ["input-ledger", "typing-lease"], "typing-lease")).toEqual({ features: false, snapshot: false });
  });

  test("new forwarder, PC without the lease: unsupported, though the ledger still reaches it", async () => {
    expect(await readThrough(newForwarder, ["input-ledger"], "typing-lease")).toEqual({ features: false, snapshot: false });
    expect(await readThrough(newForwarder, ["input-ledger"], "input-ledger")).toEqual({ features: true, snapshot: true });
  });

  test("two hops: a lease vouched for by one forwarder of two reads as unsupported", () => {
    expect(reaches({ features: ["typing-lease"], typing_lease_hops: 1 }, "typing-lease", 2)).toBe(false);
    expect(reaches({ features: ["typing-lease"], typing_lease_hops: 2 }, "typing-lease", 2)).toBe(true);
  });
});

describe("MachineRelay input-ledger stamps", () => {
  // a mixed-version or malformed PC's frame: the bytes go on, a `writes` that is no stamp does not
  test("forwards a pty-data frame whose writes is no stamp without it, and a stamp unchanged", async () => {
    const frame = (writes: unknown) => JSON.stringify({ type: "pty-data", pane_id: "w1:p1", data: "x\u001b[0m", writes });
    for (const writes of [{ through: 6, foreign: false }, { through: "6", foreign: true }, { through: 6, foreign: true, unknown: false }]) {
      expect([writes, JSON.parse(await newForwarder(frame(writes)))]).toEqual([writes, { type: "pty-data", pane_id: "w1:p1", data: "x\u001b[0m" }]);
    }
    for (const writes of [{ through: 6, foreign: true }, { through: 6, foreign: true, unknown: true }]) {
      expect(await newForwarder(frame(writes))).toBe(frame(writes));
    }
  });
});
