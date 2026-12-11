import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { BRIDGE_PROLOGUE, BridgeChannelRefused, newBridgeKey, openBridgeChannel, serveBridgeChannel } from "./bridge-channel.ts";
import { provenTunnel } from "./bridge-proof.ts";
import { BRIDGE_PORT_TAKEN } from "./machine-setup.ts";
import { tcpForward } from "./machine-tunnel.fixture.ts";
import { openClientSecureChannel, openDaemonSecureChannel } from "../../../../packages/mux/relay-e2ee.ts";
import { pipePair } from "../../../../packages/crypto/memory-pipe.test-helpers.ts";
import type { SshConnection } from "./ssh.ts";

const TOKEN = "f".repeat(64);
const stops: (() => unknown)[] = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });
const kept = <T extends { stop(force?: boolean): unknown }>(server: T): T => { stops.push(() => server.stop(true)); return server; };

/** a bridge's HTTP side: its token alone is let in; it echoes a body and a WebSocket message, and says who reached it */
function httpBridge(heard: string[] = []) {
  return kept(Bun.serve({ hostname: "127.0.0.1", port: 0,
    async fetch(request, server) {
      heard.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get("authorization") ?? ""}`);
      if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response(null, { status: 401 });
      if (new URL(request.url).pathname === "/ws" && server.upgrade(request)) return;
      if (request.method === "POST") return new Response(await request.arrayBuffer());
      return Response.json({ ok: true });
    },
    websocket: { message(ws, message) { ws.send(message); } },
  }));
}

/** carries each connection to `target` byte for byte, keeping what went each way */
function relay(port: number, target: number) {
  const up: Uint8Array[] = [], down: Uint8Array[] = [];
  const forward = tcpForward(port, target, (direction, chunk) => (direction === "up" ? up : down).push(chunk));
  stops.push(() => forward.stop());
  const text = (chunks: Uint8Array[]) => Buffer.concat(chunks).toString("latin1");
  return { port: forward.port, sent: () => text(up), answered: () => Buffer.concat(down), stop: () => forward.stop() };
}

/** ssh as the tunnel sees it: each forward made by `forward`, ended with the connection */
const ssh = (forward: (port: number, remote: number) => { stop(): unknown }) => ({
  whenClosed: (stop: () => void) => stops.push(stop),
  forward: async (port: number, remote: number) => {
    const made = forward(port, remote);
    stops.push(() => made.stop());
    return { listening: () => true, close: async () => { await made.stop(); } };
  },
}) as unknown as SshConnection;

function bridge(heard?: string[]) {
  const http = httpBridge(heard);
  const key = newBridgeKey();
  const channel = serveBridgeChannel(key.keyPair, http.port!);
  stops.push(() => channel.stop());
  const descriptor: BridgeDescriptor = { managed_remote: true, port: http.port!, token: TOKEN, pid: process.pid, socket_path: "/s", bridge_protocol: 1, bundle_version: "61", bridge_key: key.publicKey, channel_port: channel.port };
  return { http, key, channel, descriptor };
}

describe("the bridge's protected channel", () => {
  it("carries the app's requests, bodies and WebSockets to the bridge, and its answers back", async () => {
    const { descriptor } = bridge();
    const endpoint = await provenTunnel(ssh((port, remote) => tcpForward(port, remote)), descriptor);
    const auth = { authorization: `Bearer ${endpoint.token}` };
    expect(await (await fetch(`${endpoint.url}/api/health`, { headers: auth })).json()).toEqual({ ok: true });
    expect((await fetch(`${endpoint.url}/api/health`)).status).toBe(401);
    const body = randomBytes(3 * 1024 * 1024);
    const echoed = new Uint8Array(await (await fetch(`${endpoint.url}/echo`, { method: "POST", headers: auth, body })).arrayBuffer());
    expect(Buffer.from(echoed).equals(body)).toBe(true);
    const ws = authenticatedWebSocket(`${endpoint.url.replace("http:", "ws:")}/ws`, endpoint.token);
    const echo = new Promise<string>((resolve, reject) => { ws.onmessage = (message) => resolve(String(message.data)); ws.onerror = () => reject(new Error("socket failed")); });
    ws.onopen = () => ws.send("through the channel");
    expect(await echo).toBe("through the channel");
    ws.close();
  });

  it("leaves a program that carries its bytes nothing to read: the token never crosses it in the clear", async () => {
    const { descriptor } = bridge();
    let carrier: ReturnType<typeof relay> | undefined;
    const endpoint = await provenTunnel(ssh((port, remote) => carrier = relay(port, remote)), descriptor);
    expect((await fetch(`${endpoint.url}/api/health`, { headers: { authorization: `Bearer ${endpoint.token}` } })).status).toBe(200);
    const sent = carrier!.sent();
    expect(sent).toContain("e2ee_hello");
    expect(sent).not.toContain(TOKEN);
    expect(sent).not.toContain("Bearer");
    expect(sent).not.toContain("/api/health");
  });

  it("refuses a program that answers the forward itself before the endpoint is handed out, and sends it no token", async () => {
    const { descriptor } = bridge();
    const heard: string[] = [];
    const told = await provenTunnel(ssh((port) => kept(Bun.serve({ hostname: "127.0.0.1", port, fetch: (request) => {
      heard.push(request.headers.get("authorization") ?? "");
      return Response.json({ ok: true });
    } }))), descriptor).then(() => "opened", (error: Error) => error.message);
    expect(told).toBe(BRIDGE_PORT_TAKEN);
    expect(heard.join("")).not.toContain(TOKEN);
  });

  it("refuses a man in the middle with a key of its own, even one that carries everything on to the real bridge", async () => {
    const reached: string[] = [];
    const { descriptor } = bridge(reached);
    // a channel of its own key in front of the real bridge, and what the app sent it kept
    const middle = serveBridgeChannel(newBridgeKey().keyPair, descriptor.port);
    stops.push(() => middle.stop());
    let seen: ReturnType<typeof relay> | undefined;
    const told = await provenTunnel(ssh((port) => seen = relay(port, middle.port)), descriptor).then(() => "opened", (error: Error) => error.message);
    expect(told).not.toBe("opened");
    expect(seen!.sent()).toContain("e2ee_hello");
    expect(seen!.sent()).not.toContain(TOKEN);
    expect(reached).toEqual([]);
  });

  it("refuses a bridge's answer replayed from an earlier connection", async () => {
    const { descriptor } = bridge();
    const recorder = relay(0, descriptor.channel_port!);
    (await openBridgeChannel(recorder.port, descriptor.bridge_key!, AbortSignal.timeout(5_000))).close();
    const recorded = recorder.answered();
    expect(recorded.byteLength).toBeGreaterThan(0);
    const replay = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket) { socket.write(recorded); } } }));
    const refusal = await openBridgeChannel(replay.port, descriptor.bridge_key!, AbortSignal.timeout(5_000)).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(BridgeChannelRefused);
    expect((refusal as BridgeChannelRefused).answered).toBe(true);
  });

  it("tells a listener that says nothing from one that answers wrong", async () => {
    const { descriptor } = bridge();
    const silent = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
    // the deadline is what is tested here: a short one
    const refusal = await openBridgeChannel(silent.port, descriptor.bridge_key!, AbortSignal.timeout(300)).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(BridgeChannelRefused);
    expect((refusal as BridgeChannelRefused).answered).toBe(false);
  });
});

describe("the bridge channel's own prologue", () => {
  /**
   * One handshake over an in-memory carrier with one static key, each end given a prologue or none, as the relay's openers
   * take it (the relay names none): whether it opens.
   */
  async function handshake(client: Uint8Array | undefined, daemon: Uint8Array | undefined): Promise<"open" | "refused"> {
    const key = newBridgeKey();
    const [clientEnd, daemonEnd] = pipePair();
    const settled = Promise.withResolvers<"open" | "refused">();
    const daemonOpening = openDaemonSecureChannel(daemonEnd, { daemonKeyPair: key.keyPair, ...(daemon ? { prologue: daemon } : {}) });
    daemonOpening.catch(() => settled.resolve("refused"));
    const opened = await openClientSecureChannel(clientEnd, { daemonPublicKeyB64: key.publicKey, ...(client ? { prologue: client } : {}),
      events: { onopen: () => settled.resolve("open"), onclose: () => settled.resolve("refused") } });
    const outcome = await settled.promise;
    opened.close();
    await daemonOpening.then((channel) => channel.close(), () => {});
    return outcome;
  }

  it("never completes a bridge handshake against the relay's of the same key, either way round", async () => {
    const bridge = BRIDGE_PROLOGUE;
    expect(await handshake(bridge, bridge)).toBe("open");
    expect(await handshake(undefined, undefined)).toBe("open");
    expect(await handshake(bridge, undefined)).toBe("refused");
    expect(await handshake(undefined, bridge)).toBe("refused");
  });
});
