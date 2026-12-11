import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Delivered, Json, Link, Result, SubscribeParams } from "../../../packages/fap-link/link.ts";
import * as herdrClient from "../herdr/client.ts";
import { createServer, type ServerInstance } from "../index.ts";
import * as runtimeCapabilities from "../runtime/capabilities.ts";
import type { Access } from "../services/access/access.ts";
import * as fapBridge from "../services/fap/bridge.ts";
import { createThreadHub } from "../services/fap/thread-hub.ts";
import type { MachineManager } from "../services/machines/machines.ts";
import { dispatchMutationRegistered } from "./dispatch-routes.ts";
import {
  FAP_HANDOFF_TERMINAL_PATH,
  FAP_RELEASE_HANDOFF_PATH,
  type FapMachineLookup,
  fapRefusal,
  fapSessionMode,
  handleFapHandoffTerminal,
  handleFapReleaseHandoff,
  handleFapSocket,
  type HandoffLaunchRequest,
  MAX_SESSIONS,
} from "./fap-routes.ts";
import { handleMachineRequest, MACHINE_PROXY_PATH } from "./machine-api.ts";

const fake = fileURLToPath(new URL("../services/fap/link-serve.fake.ts", import.meta.url));
const stateDir = mkdtempSync(join(tmpdir(), "ovis-fap-route-"));
let app: ServerInstance;
let watch = { id: "", token: "" };
let drive = { id: "", token: "" };

const TEST_OPS = ["thread_create", "thread_list", "thread_read", "thread_send", "harnesses", "models", "sessions", "thread_config_get"];

type Caller = "signed out" | "watch" | "drive" | "owner";
const CALLERS: readonly Caller[] = ["signed out", "watch", "drive", "owner"];
const authorization = (caller: Caller): Record<string, string> =>
  caller === "signed out" ? {} : { authorization: caller === "owner" ? "Bearer owner-token" : `Device ${caller === "watch" ? watch.token : drive.token}` };

beforeAll(() => {
  process.env["OVIS_FAP_LINK_COMMAND"] = JSON.stringify([process.execPath, fake]);
  process.env["FAKE_OPS"] = JSON.stringify(TEST_OPS);
  // the fake counts its starts here, so "the same child" in a test below is a fact and not a default
  process.env["FAKE_STATE"] = join(stateDir, "fake-starts");
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "owner-token", tailscaleOwner: null, machines: false, sidecar: false });
  const store = app.context.services.devices;
  // a first pairing is confirmed by its first use; one left unconfirmed is dropped by the next pairing
  const watching = store.pair(store.startPairing().code, "Watch", "watch");
  if (watching === null) throw new Error("the watch device did not pair");
  store.match(watching.token);
  watch = { id: watching.device.id, token: watching.token };
  const driving = store.pair(store.startPairing().code, "Drive", "drive");
  if (driving === null) throw new Error("the drive device did not pair");
  store.match(driving.token);
  drive = { id: driving.device.id, token: driving.token };
});
afterAll(async () => {
  await fapBridge.hostBridge().close();
  await app?.stop();
  delete process.env["OVIS_FAP_LINK_COMMAND"];
  delete process.env["FAKE_OPS"];
  delete process.env["FAKE_STATE"];
  rmSync(stateDir, { recursive: true, force: true });
});

/** The answer to a websocket upgrade request read as plain HTTP: what a refused upgrade gets. */
async function upgradeAnswer(path: string, caller: Caller, extra: Record<string, string> = {}, port = app.port): Promise<{ status: number; code?: string }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: {
    ...authorization(caller), upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...extra,
  } });
  const text = await response.text();
  let code: string | undefined;
  try { code = (JSON.parse(text) as { error?: { code?: string } }).error?.code; } catch { code = undefined; }
  return code === undefined ? { status: response.status } : { status: response.status, code };
}

/** A websocket that opened, or null when the upgrade was refused; bounded at 5 s. */
async function connect(path: string, caller: Caller, extra: Record<string, string> = {}, port = app.port): Promise<WebSocket | null> {
  const Socket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
  const ws = new Socket(`ws://127.0.0.1:${port}${path}`, { headers: { ...authorization(caller), ...extra } });
  return await new Promise<WebSocket | null>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("upgrade did not settle within 5 seconds")), 5_000);
    ws.addEventListener("open", () => { clearTimeout(deadline); resolve(ws); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(deadline); resolve(null); }, { once: true });
  });
}

/** Sends one frame and waits for the next message, bounded at 10 s. */
async function ask(ws: WebSocket, frame: unknown): Promise<Record<string, unknown>> {
  const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("no answer within 10 seconds")), 10_000);
    ws.addEventListener("message", (event) => { clearTimeout(deadline); resolve(JSON.parse(String(event.data)) as Record<string, unknown>); }, { once: true });
  });
  ws.send(JSON.stringify(frame));
  return answer;
}

describe("the /ws routes keep today's answers", () => {
  it("/ws: signed out 401; watch, drive and owner open the socket", async () => {
    const opened: Record<string, unknown> = {};
    for (const caller of CALLERS) {
      if (caller === "signed out") { opened[caller] = (await upgradeAnswer("/ws", caller)).status; continue; }
      const ws = await connect("/ws", caller);
      opened[caller] = ws !== null;
      ws?.close();
    }
    expect(opened).toEqual({ "signed out": 401, watch: true, drive: true, owner: true });
  });

  it("/ws?machine_id=<another PC>: signed out 401; the others hear that PC is offline (503)", async () => {
    const answered: Record<string, unknown> = {};
    for (const caller of CALLERS) answered[caller] = await upgradeAnswer("/ws?machine_id=other-pc", caller);
    expect(answered).toEqual({
      "signed out": { status: 401 },
      watch: { status: 503, code: "machine_offline" }, drive: { status: 503, code: "machine_offline" }, owner: { status: 503, code: "machine_offline" },
    });
  });

  it("/ws/<anything else>: the public app shell (200) for everyone, and no socket", async () => {
    for (const caller of CALLERS) {
      expect(await upgradeAnswer("/ws/other", caller)).toEqual({ status: 200 });
      expect((await fetch(`http://127.0.0.1:${app.port}/ws/other`, { headers: authorization(caller) })).status).toBe(200);
    }
  });
});

describe("/ws/fap", () => {
  it("refuses signed out 401 and open/portal 403 owner_only; drive and owner get operate; watch gets server-enforced read mode even with ?mode=operate", async () => {
    expect(await upgradeAnswer("/ws/fap", "signed out")).toEqual({ status: 401, code: "unauthorized" });
    expect(fapRefusal({ level: "full", via: "open", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "watch" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapSessionMode({ level: "full", via: "device", role: "watch" })).toBe("read");
    expect(fapSessionMode({ level: "full", via: "token", role: "drive" }, new URL("http://127.0.0.1/ws/fap?mode=read"))).toBe("read");
    for (const caller of ["drive", "owner"] as const) {
      const ws = await connect("/ws/fap", caller);
      expect(ws).not.toBeNull();
      if (ws === null) continue;
      expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "operate", ops: TEST_OPS } });
      expect(await ask(ws, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }))
        .toMatchObject({ id: 2, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });
      ws.close();
    }

    // owner may opt into read mode
    const ownerRead = await connect("/ws/fap?mode=read", "owner");
    expect(ownerRead).not.toBeNull();
    if (ownerRead !== null) {
      expect(await ask(ownerRead, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "read", ops: ["thread_list", "thread_read", "harnesses"] } });
      ownerRead.close();
    }

    // watch device is forced to read mode even when requesting ?mode=operate
    const watchWs = await connect("/ws/fap?mode=operate", "watch");
    expect(watchWs).not.toBeNull();
    if (watchWs !== null) {
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "read", ops: ["thread_list", "thread_read", "harnesses"] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }))
        .toMatchObject({ id: 2, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_read", params: { thread: "00000000-0000-7000-8000-0000000000c1" } } }))
        .toMatchObject({ id: 3, result: { kind: "ok", thread: { name: "codex-c1" } } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 4, method: "call", params: { op: "harnesses", params: {} } }))
        .toMatchObject({ id: 4, result: { kind: "ok", harnesses: [{ id: "codex" }] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 5, method: "subscribe", params: { thread: "00000000-0000-7000-8000-0000000000c1" } }))
        .toEqual({ jsonrpc: "2.0", id: 5, result: { sub: 5 } });
      watchWs.send(JSON.stringify({ jsonrpc: "2.0", method: "cancel", params: { id: 5 } }));

      let id = 6;
      for (const op of ["thread_create", "thread_send", "models", "sessions", "thread_config_get"]) {
        expect(await ask(watchWs, { jsonrpc: "2.0", id, method: "call", params: { op, params: {} } }))
          .toMatchObject({ id, error: { code: 102, data: { op } } });
        id += 1;
      }
      expect(await ask(watchWs, { jsonrpc: "2.0", id, method: "call", params: { op: "thread_list", params: { all_scope: true } } }))
        .toMatchObject({ id, error: { code: 102, data: { field: "all_scope" } } });
      id += 1;
      expect(await ask(watchWs, { jsonrpc: "2.0", id, method: "call", params: { op: "thread_read", params: { thread: "00000000-0000-7000-8000-0000000000c1", all_scope: true } } }))
        .toMatchObject({ id, error: { code: 102, data: { field: "all_scope" } } });
      watchWs.close();
    }
  });

  it("refuses another origin 403 and refuses remote machine_id 403 feature_disabled by default", async () => {
    expect(await upgradeAnswer("/ws/fap", "owner", { origin: "https://elsewhere.example" })).toEqual({ status: 403 });
    expect(await upgradeAnswer("/ws/fap?machine_id=other-pc", "owner")).toEqual({ status: 403, code: "feature_disabled" });
  });

  it("upgrades behind a proxy that forwards wss, as /ws does", async () => {
    const ws = await connect("/ws/fap", "owner", { host: "proxy.example.test", origin: "https://proxy.example.test", "x-forwarded-proto": "wss", "sec-fetch-site": "same-origin" });
    expect(ws).not.toBeNull();
    ws?.close();
  });

  it("keeps the same child serving another socket after one sent a line out of grammar", async () => {
    const bad = await connect("/ws/fap", "owner");
    const good = await connect("/ws/fap", "drive");
    if (bad === null || good === null) throw new Error("a socket did not open");
    for (const ws of [bad, good]) expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } })).toMatchObject({ id: 1, result: { wire: 1 } });
    const before = await ask(good, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }) as { result: { start: number } };
    const closed = new Promise<number>((resolve) => bad.addEventListener("close", (event) => resolve(event.code), { once: true }));
    bad.send("{not json");
    expect(await closed).toBe(1002);
    const after = await ask(good, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_list", params: {} } }) as { result: { kind: string; start: number } };
    expect(after.result.kind).toBe("ok");
    expect(after.result.start).toBe(before.result.start);
    good.close();
  });

  it("answers 503 busy past MAX_SESSIONS sockets", async () => {
    const open: WebSocket[] = [];
    try {
      for (let i = 0; i < MAX_SESSIONS; i += 1) {
        const ws = await connect("/ws/fap", "owner");
        if (ws === null) throw new Error(`socket ${i} did not open`);
        open.push(ws);
      }
      expect(await upgradeAnswer("/ws/fap", "owner")).toEqual({ status: 503, code: "busy" });
    } finally {
      const closing = open.map((ws) => new Promise<void>((resolve) => { ws.addEventListener("close", () => resolve(), { once: true }); ws.close(); }));
      await Promise.all(closing);
    }
  });

  it("closes a device's link socket, hello done, when the device is changed to watch", async () => {
    const ws = await connect("/ws/fap", "drive");
    if (ws === null) throw new Error("the drive device's socket did not open");
    expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } })).toMatchObject({ id: 1, result: { wire: 1 } });
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (event) => resolve(event.code), { once: true }));
    app.context.services.devices.update(drive.id, { role: "watch" });
    expect(await closed).toBe(1008);
    app.context.services.devices.update(drive.id, { role: "drive" });
  });

  it("closes a connected watch device's /ws/fap socket on revocation", async () => {
    const store = app.context.services.devices;
    const ephemeral = store.pair(store.startPairing().code, "Watch Revoke", "watch");
    if (ephemeral === null) throw new Error("ephemeral watch device did not pair");
    store.match(ephemeral.token);
    const ws = await connect("/ws/fap", "signed out", { authorization: `Device ${ephemeral.token}` });
    if (ws === null) throw new Error("the watch device's socket did not open");
    expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
      .toMatchObject({ id: 1, result: { wire: 1, access: "read" } });
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (event) => resolve(event.code), { once: true }));
    store.revoke(ephemeral.device.id);
    expect(await closed).toBe(1008);
  });

  it("refuses /ws/fap with 400 unsupported on a fapDisabled server without touching hostBridge", async () => {
    const disabledStateDir = mkdtempSync(join(tmpdir(), "ovis-fap-disabled-"));
    const bridgeSpy = spyOn(fapBridge, "hostBridge");
    const disabledApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: disabledStateDir,
      token: "disabled-token",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      fapDisabled: true,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${disabledApp.port}/ws/fap`, {
        headers: {
          authorization: "Bearer disabled-token",
          upgrade: "websocket",
          connection: "Upgrade",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "unsupported" } });
      expect(bridgeSpy).not.toHaveBeenCalled();
    } finally {
      bridgeSpy.mockRestore();
      await disabledApp.stop();
      rmSync(disabledStateDir, { recursive: true, force: true });
    }
  });
});

describe("/ws/fap remote FapRelay", () => {
  it("refuses hc-only, disconnected, and own-window-only machines, and relays valid remote machines", async () => {
    const owner: Access = { level: "full", via: "token", role: "drive" };
    const watchAccess: Access = { level: "full", via: "device", role: "watch" };
    let trackedCloses: (() => void)[] = [];
    let untracked = 0;

    const machines: FapMachineLookup = {
      endpoint: (id) => {
        if (id === "remote-ssh") return { url: `http://127.0.0.1:${app.port}`, token: "owner-token" };
        if (id === "hc-proxy") return { url: `http://127.0.0.1:${app.port}`, token: "owner-token" };
        return undefined;
      },
      ownWindowDrives: (id) => id === "window-only",
      trackTerminal: (_id, close) => {
        trackedCloses.push(close);
        return () => { untracked += 1; };
      },
      list: () => [
        { id: "remote-ssh", kind: "ssh" },
        { id: "hc-proxy", kind: "hc" },
        { id: "offline-ssh", kind: "ssh" },
        { id: "window-only", kind: "relay" },
      ],
    };

    const hcReply = await handleFapSocket(new Request("http://127.0.0.1/ws/fap?machine_id=hc-proxy"), owner, () => true, { machines, remoteEnabled: true });
    expect(hcReply?.status).toBe(400);
    expect(await hcReply?.json()).toMatchObject({ error: { code: "unsupported" } });

    const offlineReply = await handleFapSocket(new Request("http://127.0.0.1/ws/fap?machine_id=offline-ssh"), owner, () => true, { machines, remoteEnabled: true });
    expect(offlineReply?.status).toBe(502);
    expect(await offlineReply?.json()).toMatchObject({ error: { code: "disconnected" } });

    const windowReply = await handleFapSocket(new Request("http://127.0.0.1/ws/fap?machine_id=window-only"), owner, () => true, { machines, windowCredential: false, remoteEnabled: true });
    expect(windowReply?.status).toBe(403);

    // Real end-to-end relay against the running local server in readOnly (watch) mode using the device's own credential.
    let boundOwner: Parameters<Parameters<typeof handleFapSocket>[2]>[0] | undefined;
    let upgradedReadOnly: boolean | undefined;
    const relayReply = await handleFapSocket(
      new Request("http://127.0.0.1/ws/fap?machine_id=remote-ssh", { headers: { authorization: `Device ${watch.token}` } }),
      watchAccess,
      (socketOwner, readOnly) => { boundOwner = socketOwner; upgradedReadOnly = readOnly; return true; },
      { machines, remoteEnabled: true },
    );
    expect(relayReply).toBeUndefined();
    expect(upgradedReadOnly).toBe(true);
    expect(boundOwner).toBeDefined();
    expect(trackedCloses.length).toBe(1);

    const received: Record<string, unknown>[] = [];
    const waiters: Array<(msg: Record<string, unknown>) => void> = [];
    const nextMsg = () => new Promise<Record<string, unknown>>((resolve) => {
      const queued = received.shift();
      if (queued !== undefined) resolve(queued);
      else waiters.push(resolve);
    });
    let clientClosed: number | undefined;
    boundOwner!.bind({
      send(raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter !== undefined) waiter(parsed);
        else received.push(parsed);
        return raw.length;
      },
      getBufferedAmount: () => 0,
      large: () => 0,
      close(code) { clientClosed = code; },
    });

    boundOwner!.message(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }));
    expect(await nextMsg()).toMatchObject({ id: 1, result: { access: "read", ops: ["thread_list", "thread_read", "harnesses"] } });

    boundOwner!.message(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t1" } } }));
    expect(await nextMsg()).toMatchObject({ id: 2, error: { code: 102, data: { op: "thread_send" } } });

    boundOwner!.message(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_list", params: {} } }));
    expect(await nextMsg()).toMatchObject({ id: 3, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });

    // Disconnect trigger tears down the relay and untracks cleanly.
    trackedCloses[0]!();
    expect(clientClosed).toBe(1012);
    expect(untracked).toBe(1);
    trackedCloses = [];
  });
});

describe("POST /api/fap/handoff-terminal and /api/fap/release-handoff", () => {
  function fakeLink(threads: Record<string, Record<string, unknown>>): { link: Link; calls: Array<{ op: string; params: Json }> } {
    const calls: Array<{ op: string; params: Json }> = [];
    const link: Link = {
      async hello() {
        return {
          link: 1,
          ops: ["thread_list", "thread_read", "thread_send", "thread_interrupt"],
          access: "operate",
          preset_ceiling: "auto",
          host_id: "00000000-0000-4000-8000-00000000fa99",
          skill_head: "test",
        };
      },
      async call(op, params): Promise<Result> {
        calls.push({ op, params });
        const thread = (params as Record<string, unknown>)["thread"] as string | undefined;
        if (op === "thread_read") {
          const found = thread === undefined ? undefined : threads[thread];
          if (found === undefined) return { kind: "error", error: { code: "not_found", message: `thread ${thread} not found` } };
          return { kind: "ok", thread: found } as Result;
        }
        if (op === "thread_interrupt") return { kind: "ok", interrupted: true };
        if (op === "thread_send") return { kind: "ok", thread: thread ?? "t1", turn_id: "turn-99" };
        return { kind: "ok" };
      },
      subscribe(_params: SubscribeParams): AsyncIterable<Delivered> {
        return {
          async *[Symbol.asyncIterator]() {
            yield { kind: "cursor", seq: 0 };
            yield { kind: "idle", seq: 1 };
          },
        };
      },
      async close() {},
    };
    return { link, calls };
  }

  it("registers both POST routes in DISPATCH_MUTATIONS / LOCAL_DRIVE_POSTS", () => {
    expect(dispatchMutationRegistered("POST", FAP_HANDOFF_TERMINAL_PATH)).toBe(true);
    expect(dispatchMutationRegistered("POST", FAP_RELEASE_HANDOFF_PATH)).toBe(true);
  });

  it("supports auto (co-attach), fork, takeover (interrupt + write-lock), and release-handoff end to end", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-handoff-"));
    const codexHome = join(tmp, "codex");
    mkdirSync(join(codexHome, "app-server"), { recursive: true });
    const sockPath = join(codexHome, "app-server", "app-server.sock");
    writeFileSync(sockPath, "");

    const { link, calls } = fakeLink({
      "t-codex": { thread: "t-codex", harness: "codex", surface: "app-server", session_id: "codex-s1", cwd: "/tmp/proj", status: "idle" },
      "t-claude": { thread: "t-claude", harness: "claude", session_id: "claude-s1", cwd: "/tmp/proj", status: "running" },
    });
    const hub = createThreadHub(link);
    const launched: HandoffLaunchRequest[] = [];
    let paneCounter = 0;

    const handoffApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "state"),
      token: "owner-token",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      codexHome,
      experimentalFapRelayHandoff: true,
      fapHub: hub,
      fapHandoffLauncher: async (req) => {
        launched.push(req);
        paneCounter += 1;
        return { workspaceId: req.workspaceId ?? `ws-${paneCounter}`, tabId: req.tabId ?? `tab-${paneCounter}`, paneId: `pane-${paneCounter}` };
      },
    });
    const origin = `http://127.0.0.1:${handoffApp.port}`;

    try {
      const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json", authorization: "Bearer owner-token", ...headers },
          body: JSON.stringify(body),
        });

      // Open/portal refusal check directly on handler.
      const openRefused = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, { method: "POST", headers: { origin }, body: JSON.stringify({ thread: "t-claude" }) }),
        { level: "full", via: "open", role: "drive" },
        { hub },
      );
      expect(openRefused.status).toBe(403);
      expect(await openRefused.json()).toMatchObject({ error: { code: "owner_only" } });

      const portalRelease = await handleFapReleaseHandoff(
        new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, { method: "POST", headers: { origin }, body: JSON.stringify({ thread: "t-claude" }) }),
        { level: "full", via: "portal", role: "drive" },
        hub,
      );
      expect(portalRelease.status).toBe(403);

      // 1. auto on codex app-server resolves co-attach using detected shared socket, no lock.
      const resAuto = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-codex", mode: "auto" });
      expect(resAuto.status).toBe(200);
      expect(await resAuto.json()).toEqual({
        ok: true,
        thread: "t-codex",
        workspaceId: "ws-1",
        tabId: "tab-1",
        paneId: "pane-1",
        mode: "co-attach",
        argv: ["codex", "resume", "--remote", `unix://${sockPath}`, "codex-s1"],
        requiresLock: false,
      });
      expect(hub.isWriteLocked("t-codex")).toBe(false);
      expect(launched[0]?.plan.labels).toMatchObject({
        "ovis.fap_thread": "t-codex",
        "ovis.fap_harness": "codex",
        "ovis.handoff_mode": "co-attach",
        "ovis.fap_owner_only": "1",
      });

      // 2. fork on claude creates forked pane without locking.
      const resFork = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "fork", placement: "new-tab", workspaceId: "ws-existing" });
      expect(resFork.status).toBe(200);
      expect(await resFork.json()).toMatchObject({
        ok: true,
        workspaceId: "ws-existing",
        paneId: "pane-2",
        mode: "fork",
        argv: ["claude", "--resume", "claude-s1", "--fork-session"],
        requiresLock: false,
      });
      expect(hub.isWriteLocked("t-claude")).toBe(false);

      // 3. takeover on active claude thread interrupts first, launches, and locks writes on /ws/fap.
      const resTakeover = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "takeover" });
      expect(resTakeover.status).toBe(200);
      expect(await resTakeover.json()).toMatchObject({
        ok: true,
        paneId: "pane-3",
        mode: "takeover",
        argv: ["claude", "--resume", "claude-s1"],
        requiresLock: true,
      });
      expect(calls.some((c) => c.op === "thread_interrupt" && (c.params as Record<string, unknown>)["thread"] === "t-claude")).toBe(true);
      expect(hub.lockedPaneOf("t-claude")).toBe("pane-3");

      // Duplicate takeover while locked is refused 409 writes_held.
      const dupTakeover = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "takeover" });
      expect(dupTakeover.status).toBe(409);
      expect(await dupTakeover.json()).toMatchObject({ error: { code: "writes_held" } });

      // /ws/fap refuses thread_send with FAP writes_held while locked.
      const ws = await connect("/ws/fap", "owner", {}, handoffApp.port);
      expect(ws).not.toBeNull();
      expect(await ask(ws!, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } })).toMatchObject({ id: 1, result: { access: "operate" } });
      expect(await ask(ws!, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t-claude", prompt: "blocked" } } }))
        .toMatchObject({ id: 2, result: { kind: "error", error: { code: "writes_held", details: { reason: "handed_off_to_pane", pane_id: "pane-3" } } } });

      // 4. release-handoff by paneId unlocks writes and /ws/fap succeeds again.
      const resRelease = await post(FAP_RELEASE_HANDOFF_PATH, { paneId: "pane-3" });
      expect(resRelease.status).toBe(200);
      expect(await resRelease.json()).toEqual({ ok: true, released: true });
      expect(hub.isWriteLocked("t-claude")).toBe(false);

      const resReleaseAgain = await post(FAP_RELEASE_HANDOFF_PATH, { thread: "t-claude" });
      expect(resReleaseAgain.status).toBe(200);
      expect(await resReleaseAgain.json()).toEqual({ ok: true, released: false });

      expect(await ask(ws!, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_send", params: { thread: "t-claude", prompt: "ok now" } } }))
        .toMatchObject({ id: 3, result: { kind: "ok", thread: "t-claude", turn_id: "turn-99" } });
      ws!.close();
    } finally {
      await handoffApp.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("authorizes SSH bridgeToken on /ws/fap and handoff routes, proxies /api/machines/:id/fap/* for owner only, and allows /api/machines/local/fap/*", async () => {
    expect(MACHINE_PROXY_PATH.test("fap/handoff-terminal")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("fap/release-handoff")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("usage")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("pane/conversation/search")).toBe(true);

    expect(fapRefusal({ level: "none", reason: "token_required" }, true)).toBeNull();
    expect(fapSessionMode({ level: "none", reason: "token_required" }, new URL("http://127.0.0.1/ws/fap"), true)).toBe("operate");
    expect(fapSessionMode({ level: "none", reason: "token_required" }, new URL("http://127.0.0.1/ws/fap?mode=read"), true)).toBe("read");

    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-remote-"));
    const { link } = fakeLink({
      "t-remote": { thread: "t-remote", harness: "claude", session_id: "claude-r1", cwd: "/tmp/remote", status: "idle" },
    });
    const hub = createThreadHub(link);
    const bridgeToken = "ssh-remote-bridge-token";
    const remoteApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "remote-state"),
      token: "remote-owner-token",
      bridgeToken,
      tailscaleOwner: null,
      machines: true,
      sidecar: false,
      experimentalFapRelayHandoff: true,
      fapHub: hub,
      fapHandoffLauncher: async (req) => ({
        workspaceId: req.workspaceId ?? "ws-remote",
        tabId: req.tabId ?? "tab-remote",
        paneId: "pane-remote-1",
      }),
    });

    try {
      // 1. Direct SSH bridgeToken connects to /ws/fap in operate and ?mode=read modes.
      const Socket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
      const openBridgeWs = async (path: string) => {
        const ws = new Socket(`ws://127.0.0.1:${remoteApp.port}${path}`, { headers: { authorization: `Bearer ${bridgeToken}` } });
        await new Promise<void>((resolve, reject) => {
          const deadline = setTimeout(() => reject(new Error("bridge ws timeout")), 5_000);
          ws.addEventListener("open", () => { clearTimeout(deadline); resolve(); }, { once: true });
          ws.addEventListener("error", () => { clearTimeout(deadline); reject(new Error("bridge ws error")); }, { once: true });
        });
        return ws;
      };

      const opWs = await openBridgeWs("/ws/fap");
      expect(await ask(opWs, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ id: 1, result: { access: "operate" } });
      opWs.close();

      const readWs = await openBridgeWs("/ws/fap?mode=read");
      expect(await ask(readWs, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ id: 1, result: { access: "read" } });
      readWs.close();

      // 2. /api/machines/:id/fap/* via handleMachineRequest: non-owner drive visitor refused 403 owner_only; owner succeeds via SSH bridgeToken.
      const fakeManager = {
        endpoint: (id: string) => id === "pc-ssh" ? { url: `http://127.0.0.1:${remoteApp.port}`, token: bridgeToken } : undefined,
        ownWindowDrives: () => false,
        trackTerminal: () => () => {},
        list: () => [{ id: "pc-ssh", kind: "ssh" }],
        retryNow: () => {},
      } as unknown as MachineManager;

      const localOrigin = "http://127.0.0.1:7317";
      const makeMachinePost = (path: string, body: unknown) =>
        new Request(`${localOrigin}/api/machines/pc-ssh/${path}`, {
          method: "POST",
          headers: { origin: localOrigin, "content-type": "application/json", "x-herdr-machine": "1" },
          body: JSON.stringify(body),
        });

      const nonOwnerRes = await handleMachineRequest(
        makeMachinePost("fap/handoff-terminal", { thread: "t-remote", mode: "takeover" }),
        fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
        false, // non-owner drive visitor (e.g. open LAN or Portal)
      );
      expect(nonOwnerRes.status).toBe(403);
      expect(await nonOwnerRes.json()).toMatchObject({ error: { code: "owner_only" } });
      expect(hub.isWriteLocked("t-remote")).toBe(false);

      const ownerHandoffRes = await handleMachineRequest(
        makeMachinePost("fap/handoff-terminal", { thread: "t-remote", mode: "takeover" }),
        fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
        true, false, undefined, undefined, false,
        { relayHandoffEnabled: true, access: { level: "full", via: "token", role: "drive" } },
      );
      expect(ownerHandoffRes.status).toBe(200);
      expect(await ownerHandoffRes.json()).toMatchObject({
        ok: true,
        paneId: "pane-remote-1",
        mode: "takeover",
        requiresLock: true,
      });
      expect(hub.lockedPaneOf("t-remote")).toBe("pane-remote-1");

      const nonOwnerReleaseRes = await handleMachineRequest(
        makeMachinePost("fap/release-handoff", { thread: "t-remote" }),
        fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
        false, false, undefined, undefined, false,
        { relayHandoffEnabled: true },
      );
      expect(nonOwnerReleaseRes.status).toBe(403);
      expect(await nonOwnerReleaseRes.json()).toMatchObject({ error: { code: "owner_only" } });
      expect(hub.isWriteLocked("t-remote")).toBe(true);

      const ownerReleaseRes = await handleMachineRequest(
        makeMachinePost("fap/release-handoff", { thread: "t-remote" }),
        fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
        true, false, undefined, undefined, false,
        { relayHandoffEnabled: true, access: { level: "full", via: "token", role: "drive" } },
      );
      expect(ownerReleaseRes.status).toBe(200);
      expect(await ownerReleaseRes.json()).toEqual({ ok: true, released: true });
      expect(hub.isWriteLocked("t-remote")).toBe(false);

      // 3. /api/machines/local/fap/* rewrites to local FAP handoff routes for owner with x-herdr-machine: 1.
      const remoteOrigin = `http://127.0.0.1:${remoteApp.port}`;
      const localHandoff = await fetch(`${remoteOrigin}/api/machines/local/fap/handoff-terminal`, {
        method: "POST",
        headers: {
          origin: remoteOrigin,
          "content-type": "application/json",
          "x-herdr-machine": "1",
          authorization: "Bearer remote-owner-token",
        },
        body: JSON.stringify({ thread: "t-remote", mode: "takeover" }),
      });
      expect(localHandoff.status).toBe(200);
      expect(hub.lockedPaneOf("t-remote")).toBe("pane-remote-1");

      const localRelease = await fetch(`${remoteOrigin}/api/machines/local/fap/release-handoff`, {
        method: "POST",
        headers: {
          origin: remoteOrigin,
          "content-type": "application/json",
          "x-herdr-machine": "1",
          authorization: "Bearer remote-owner-token",
        },
        body: JSON.stringify({ thread: "t-remote" }),
      });
      expect(localRelease.status).toBe(200);
      expect(await localRelease.json()).toEqual({ ok: true, released: true });
      expect(hub.isWriteLocked("t-remote")).toBe(false);
    } finally {
      await remoteApp.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("forwards plan.env and direction into paneSplit during default split handoff", async () => {
    const { link } = fakeLink({
      "t-split": { thread: "t-split", harness: "claude", session_id: "claude-split", cwd: "/tmp/split", status: "idle" },
    });
    const hub = createThreadHub(link);
    const capSpy = spyOn(runtimeCapabilities, "capabilities").mockReturnValue(runtimeCapabilities.HERDR_CORE);
    const snapSpy = spyOn(herdrClient, "sessionSnapshot").mockResolvedValue({
      version: "test", protocol: 22, workspaces: [], tabs: [], layouts: [], agents: [],
      panes: [{ pane_id: "pane-root", terminal_id: "pane-root", workspace_id: "ws-split", tab_id: "tab-split", agent_status: "idle", focused: false, revision: 0 }],
      focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null,
    } as never);
    const splitCalls: Parameters<typeof herdrClient.paneSplit>[] = [];
    const splitSpy = spyOn(herdrClient, "paneSplit").mockImplementation(async (...args) => {
      splitCalls.push(args);
      return { workspace_id: "ws-split", tab_id: "tab-split", pane_id: "pane-split-2" } as Awaited<ReturnType<typeof herdrClient.paneSplit>>;
    });

    try {
      const origin = "http://127.0.0.1:7317";
      const response = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({
            thread: "t-split",
            mode: "fork",
            placement: "split",
            paneId: "pane-root",
            direction: "down",
          }),
        }),
        { level: "full", via: "token", role: "drive" },
        {
          hub,
          featureEnabled: true,
          resolveEndpoints: () => ({ env: { FAP_HANDOFF_ENV: "preserved" } }),
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        workspaceId: "ws-split",
        tabId: "tab-split",
        paneId: "pane-split-2",
        mode: "fork",
      });
      expect(splitCalls).toHaveLength(1);
      expect(splitCalls[0]).toEqual([
        "pane-root",
        "down",
        false,
        undefined,
        {
          cwd: "/tmp/split",
          argv: ["claude", "--resume", "claude-split", "--fork-session"],
          env: { FAP_HANDOFF_ENV: "preserved" },
          labels: {
            "ovis.fap_thread": "t-split",
            "ovis.fap_harness": "claude",
            "ovis.handoff_mode": "fork",
            "ovis.fap_owner_only": "1",
            "ovis.opener": "sdk",
          },
        },
      ]);
    } finally {
      splitSpy.mockRestore();
      snapSpy.mockRestore();
      capSpy.mockRestore();
    }
  });

  it("refuses hc-only, fapUnsupported, and localFiles: false targets in machine proxy and hc proxy hosts without calling hub or launcher", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-hc-refuse-"));
    const { link, calls } = fakeLink({
      "t-active": { thread: "t-active", harness: "claude", session_id: "claude-a1", cwd: "/tmp/proj", status: "running" },
    });
    const hub = createThreadHub(link);
    let launchCount = 0;

    // 1. Real server that WOULD succeed if reached by the machine proxy.
    const backendApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "backend-state"),
      token: "backend-owner-token",
      bridgeToken: "backend-bridge-token",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      experimentalFapRelayHandoff: true,
      fapHub: hub,
      fapHandoffLauncher: async () => {
        launchCount += 1;
        return { workspaceId: "ws-1", tabId: "tab-1", paneId: "pane-1" };
      },
    });

    // 2. hc-only proxy host itself (localFiles: false, fapDisabled: true) as machine-entry.ts configures it.
    const hcProxyApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "hc-proxy-state"),
      token: "hc-proxy-token",
      machines: false,
      bridgeOnly: true,
      localFiles: false,
      fapDisabled: true,
      experimentalFapRelayHandoff: true,
      sidecar: false,
      fapHub: hub,
      fapHandoffLauncher: async () => {
        launchCount += 1;
        return { workspaceId: "ws-hc", tabId: "tab-hc", paneId: "pane-hc" };
      },
    });

    try {
      const fakeManager = {
        endpoint: () => ({ url: `http://127.0.0.1:${backendApp.port}`, token: "backend-bridge-token" }),
        ownWindowDrives: () => false,
        trackTerminal: () => () => {},
        list: () => [
          { id: "hc-machine", kind: "hc" },
          { id: "unsupported-ssh", kind: "ssh", fapUnsupported: true },
          { id: "remote-files-pc", kind: "address", localFiles: false },
        ],
        retryNow: () => {},
      } as unknown as MachineManager;

      const localOrigin = "http://127.0.0.1:7317";
      for (const machineId of ["hc-machine", "unsupported-ssh", "remote-files-pc"]) {
        for (const [subpath, body] of [
          ["fap/handoff-terminal", { thread: "t-active", mode: "takeover" }],
          ["fap/release-handoff", { thread: "t-active" }],
        ] as const) {
          const res = await handleMachineRequest(
            new Request(`${localOrigin}/api/machines/${machineId}/${subpath}`, {
              method: "POST",
              headers: { origin: localOrigin, "content-type": "application/json", "x-herdr-machine": "1" },
              body: JSON.stringify(body),
            }),
            fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
            true, false, undefined, undefined, false,
            { relayHandoffEnabled: true },
          );
          expect(res.status).toBe(400);
          expect(await res.json()).toMatchObject({ error: { code: "unsupported" } });
        }
      }

      // Direct requests to the hc-only proxy host itself refuse /ws/fap, handoff-terminal, and release-handoff with 400 unsupported.
      const hcOrigin = `http://127.0.0.1:${hcProxyApp.port}`;
      const wsRes = await fetch(`${hcOrigin}/ws/fap`, {
        headers: {
          authorization: "Bearer hc-proxy-token",
          upgrade: "websocket",
          connection: "Upgrade",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
      expect(wsRes.status).toBe(400);
      expect(await wsRes.json()).toMatchObject({ error: { code: "unsupported" } });

      const handoffRes = await fetch(`${hcOrigin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin: hcOrigin, "content-type": "application/json", authorization: "Bearer hc-proxy-token" },
        body: JSON.stringify({ thread: "t-active", mode: "takeover" }),
      });
      expect(handoffRes.status).toBe(400);
      expect(await handoffRes.json()).toMatchObject({ error: { code: "unsupported" } });

      const releaseRes = await fetch(`${hcOrigin}${FAP_RELEASE_HANDOFF_PATH}`, {
        method: "POST",
        headers: { origin: hcOrigin, "content-type": "application/json", authorization: "Bearer hc-proxy-token" },
        body: JSON.stringify({ thread: "t-active" }),
      });
      expect(releaseRes.status).toBe(400);
      expect(await releaseRes.json()).toMatchObject({ error: { code: "unsupported" } });

      // Neither hub nor launcher was invoked by any refused request.
      expect(calls).toEqual([]);
      expect(launchCount).toBe(0);
    } finally {
      await hcProxyApp.stop();
      await backendApp.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preflights runtime and placement before thread_interrupt and aborts handoff when thread_interrupt errors or throws", async () => {
    const origin = "http://127.0.0.1:7317";
    const owner: Access = { level: "full", via: "token", role: "drive" };

    // (a) Unsupported runtime (HERDR, attach !== "hc") fails BEFORE thread_interrupt (and thread_read) is called.
    const { link: rtLink, calls: rtCalls } = fakeLink({
      "t-active": { thread: "t-active", harness: "claude", session_id: "claude-s1", cwd: "/tmp/proj", status: "running" },
    });
    const rtHub = createThreadHub(rtLink);
    const capSpy = spyOn(runtimeCapabilities, "capabilities").mockReturnValue(runtimeCapabilities.HERDR);
    try {
      const rtRes = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "t-active", mode: "takeover" }),
        }),
        owner,
        { hub: rtHub, featureEnabled: true },
      );
      expect(rtRes.status).toBe(400);
      expect(await rtRes.json()).toMatchObject({ error: { code: "unsupported" } });
      expect(rtCalls).toEqual([]);
    } finally {
      capSpy.mockRestore();
    }

    // Invalid placement fails BEFORE thread_interrupt is called.
    const badPlacementRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-active", mode: "takeover", placement: "new-tab", workspaceId: "" }),
      }),
      owner,
      { hub: rtHub, featureEnabled: true, launchTerminal: async () => ({ workspaceId: "w", tabId: "t", paneId: "p" }) },
    );
    expect(badPlacementRes.status).toBe(400);
    expect(await badPlacementRes.json()).toMatchObject({ error: { code: "invalid_body" } });
    expect(rtCalls).toEqual([]);

    // (b) thread_interrupt returning { kind: "error" } aborts handoff and does NOT call launcher or lock.
    let errLaunchCalls = 0;
    const errLink: Link = {
      ...rtLink,
      async call(op, params): Promise<Result> {
        if (op === "thread_interrupt") {
          return { kind: "error", error: { code: "harness_unavailable", message: "turn could not be interrupted" } };
        }
        return rtLink.call(op, params);
      },
    };
    const errHub = createThreadHub(errLink);
    const errRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-active", mode: "takeover" }),
      }),
      owner,
      {
        hub: errHub,
        featureEnabled: true,
        launchTerminal: async () => {
          errLaunchCalls += 1;
          return { workspaceId: "ws-1", tabId: "tab-1", paneId: "pane-1" };
        },
      },
    );
    expect(errRes.status).toBe(502);
    expect(await errRes.json()).toMatchObject({ error: { code: "harness_unavailable", message: "turn could not be interrupted" } });
    expect(errLaunchCalls).toBe(0);
    expect(errHub.isWriteLocked("t-active")).toBe(false);

    // (c) thread_interrupt throwing aborts handoff with 502 interrupt_failed and does NOT call launcher or lock.
    let throwLaunchCalls = 0;
    const throwLink: Link = {
      ...rtLink,
      async call(op, params): Promise<Result> {
        if (op === "thread_interrupt") {
          throw new Error("link pipe dropped");
        }
        return rtLink.call(op, params);
      },
    };
    const throwHub = createThreadHub(throwLink);
    const throwRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-active", mode: "takeover" }),
      }),
      owner,
      {
        hub: throwHub,
        featureEnabled: true,
        launchTerminal: async () => {
          throwLaunchCalls += 1;
          return { workspaceId: "ws-1", tabId: "tab-1", paneId: "pane-1" };
        },
      },
    );
    expect(throwRes.status).toBe(502);
    expect(await throwRes.json()).toMatchObject({ error: { code: "interrupt_failed", message: "link pipe dropped" } });
    expect(throwLaunchCalls).toBe(0);
    expect(throwHub.isWriteLocked("t-active")).toBe(false);
  });

  it("refuses stale or mismatched (thread, paneId) release-handoff with 409 conflict without disturbing current lock", async () => {
    const origin = "http://127.0.0.1:7317";
    const owner: Access = { level: "full", via: "token", role: "drive" };
    const { link } = fakeLink({
      "t-handoff": { thread: "t-handoff", harness: "claude", session_id: "claude-s1", cwd: "/tmp/proj", status: "idle" },
    });
    const hub = createThreadHub(link);
    const panes = ["pane-A", "pane-B"];
    let index = 0;
    const launchTerminal = async () => {
      const paneId = panes[index] ?? "pane-extra";
      index += 1;
      return { workspaceId: "ws-1", tabId: "tab-1", paneId };
    };

    const postHandoff = () =>
      handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "t-handoff", mode: "takeover" }),
        }),
        owner,
        { hub, featureEnabled: true, launchTerminal },
      );

    const postRelease = (body: Record<string, unknown>) =>
      handleFapReleaseHandoff(
        new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        owner,
        hub,
        false,
        { featureEnabled: true },
      );

    // 1. First takeover locks t-handoff to pane-A, then pane-A releases cleanly.
    expect((await postHandoff()).status).toBe(200);
    expect(hub.lockedPaneOf("t-handoff")).toBe("pane-A");
    const relA = await postRelease({ thread: "t-handoff", paneId: "pane-A" });
    expect(relA.status).toBe(200);
    expect(await relA.json()).toEqual({ ok: true, released: true });
    expect(hub.isWriteLocked("t-handoff")).toBe(false);

    // 2. Second takeover locks t-handoff to pane-B.
    expect((await postHandoff()).status).toBe(200);
    expect(hub.lockedPaneOf("t-handoff")).toBe("pane-B");

    // 3. Stale release from pane-A must fail 409 conflict and leave pane-B's lock intact.
    const staleRes = await postRelease({ thread: "t-handoff", paneId: "pane-A" });
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toMatchObject({ error: { code: "conflict" } });
    expect(hub.lockedPaneOf("t-handoff")).toBe("pane-B");

    // 4. Mismatched pair (different thread + pane-B) must also fail 409 conflict and leave pane-B's lock intact.
    const mismatchRes = await postRelease({ thread: "t-other", paneId: "pane-B" });
    expect(mismatchRes.status).toBe(409);
    expect(await mismatchRes.json()).toMatchObject({ error: { code: "conflict" } });
    expect(hub.lockedPaneOf("t-handoff")).toBe("pane-B");

    // 5. Exact pair (t-handoff, pane-B) succeeds and unlocks; a second release is idempotent (released: false).
    const relB = await postRelease({ thread: "t-handoff", paneId: "pane-B" });
    expect(relB.status).toBe(200);
    expect(await relB.json()).toEqual({ ok: true, released: true });
    expect(hub.isWriteLocked("t-handoff")).toBe(false);

    const relBAgain = await postRelease({ thread: "t-handoff", paneId: "pane-B" });
    expect(relBAgain.status).toBe(200);
    expect(await relBAgain.json()).toEqual({ ok: true, released: false });
  });

  it("disables remote FAP relay and terminal handoff by default (feature_disabled) without touching hub or launcher", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-default-off-"));
    const { link, calls } = fakeLink({
      "t-1": { thread: "t-1", harness: "claude", session_id: "s-1", cwd: "/tmp", status: "idle" },
    });
    const hub = createThreadHub(link);
    let launches = 0;

    // Default ServerOptions: experimentalFapRelayHandoff is omitted (defaults to false).
    const defaultApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "state"),
      token: "owner-token",
      tailscaleOwner: null,
      machines: true,
      sidecar: false,
      fapHub: hub,
      fapHandoffLauncher: async () => {
        launches += 1;
        return { workspaceId: "ws-1", tabId: "tab-1", paneId: "pane-1" };
      },
    });
    const origin = `http://127.0.0.1:${defaultApp.port}`;

    try {
      // 1. Remote /ws/fap?machine_id=lab refused 403 feature_disabled.
      expect(await upgradeAnswer("/ws/fap?machine_id=lab", "owner", {}, defaultApp.port)).toEqual({
        status: 403,
        code: "feature_disabled",
      });

      // 2. Local handoff-terminal and release-handoff refused 403 feature_disabled.
      const handoff = await fetch(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", authorization: "Bearer owner-token" },
        body: JSON.stringify({ thread: "t-1", mode: "takeover" }),
      });
      expect(handoff.status).toBe(403);
      expect(await handoff.json()).toMatchObject({ error: { code: "feature_disabled" } });

      const release = await fetch(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", authorization: "Bearer owner-token" },
        body: JSON.stringify({ thread: "t-1" }),
      });
      expect(release.status).toBe(403);
      expect(await release.json()).toMatchObject({ error: { code: "feature_disabled" } });

      // 3. Remote /api/machines/:id/fap/* refused 403 feature_disabled before touching manager.endpoint().
      const remoteHandoff = await fetch(`${origin}/api/machines/lab/fap/handoff-terminal`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", "x-herdr-machine": "1", authorization: "Bearer owner-token" },
        body: JSON.stringify({ thread: "t-1", mode: "takeover" }),
      });
      expect(remoteHandoff.status).toBe(403);
      expect(await remoteHandoff.json()).toMatchObject({ error: { code: "feature_disabled" } });

      const remoteRelease = await fetch(`${origin}/api/machines/lab/fap/release-handoff`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", "x-herdr-machine": "1", authorization: "Bearer owner-token" },
        body: JSON.stringify({ thread: "t-1" }),
      });
      expect(remoteRelease.status).toBe(403);
      expect(await remoteRelease.json()).toMatchObject({ error: { code: "feature_disabled" } });

      // Neither hub nor launcher was invoked.
      expect(calls).toEqual([]);
      expect(launches).toBe(0);

      // 4. Local /ws/fap still works with default server options.
      const localWs = await connect("/ws/fap", "owner", {}, defaultApp.port);
      expect(localWs).not.toBeNull();
      expect(await ask(localWs!, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ id: 1, result: { access: "operate" } });
      localWs!.close();
    } finally {
      await defaultApp.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("authorizes the actual paired device on destination PC B, enforces revocation/downgrade on B alone, and fails closed on legacy operate peers (A1-1)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-a1-1-"));
    const stateA = join(tmp, "pc-a");
    const stateB = join(tmp, "pc-b");
    mkdirSync(stateA, { recursive: true });
    mkdirSync(stateB, { recursive: true });

    const { link: linkB } = fakeLink({
      "t-b": { thread: "t-b", harness: "claude", session_id: "s-b", cwd: "/tmp/b", status: "idle" },
    });
    const hubB = createThreadHub(linkB);

    const pcA = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: stateA,
      token: "token-a",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      experimentalFapRelayHandoff: true,
    });

    // Pair two driving devices on PC A, then copy devices.json to PC B so both hosts recognize the same device tokens.
    const storeA = pcA.context.services.devices;
    const dRevoked = storeA.pair(storeA.startPairing().code, "RevokedOnB", "drive");
    if (dRevoked === null) throw new Error("failed to pair dRevoked");
    storeA.match(dRevoked.token);

    const dWatchOnB = storeA.pair(storeA.startPairing().code, "WatchOnB", "drive");
    if (dWatchOnB === null) throw new Error("failed to pair dWatchOnB");
    storeA.match(dWatchOnB.token);

    cpSync(stateA, stateB, { recursive: true });

    const pcB = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: stateB,
      token: "token-b",
      bridgeToken: "bridge-b-strong-owner-secret",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      experimentalFapRelayHandoff: true,
      fapHub: hubB,
      fapHandoffLauncher: async () => ({ workspaceId: "ws-b", tabId: "tab-b", paneId: "pane-b" }),
    });

    // On PC B alone: revoke dRevoked and downgrade dWatchOnB to watch (both remain drive on PC A!).
    pcB.context.services.devices.revoke(dRevoked.device.id);
    pcB.context.services.devices.update(dWatchOnB.device.id, { role: "watch" });

    // Legacy peer WS server that ignores ?mode=read and answers access: "operate" with write ops.
    const legacyServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req, server) {
        if (server.upgrade(req)) return undefined;
        return new Response("upgrade required", { status: 426 });
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as { id?: number; method?: string };
          if (msg.method === "hello") {
            ws.send(JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { link: 1, wire: 1, access: "operate", ops: ["thread_list", "thread_send"], preset_ceiling: "auto" },
            }));
          }
        },
      },
    });

    try {
      const machines: FapMachineLookup = {
        endpoint: (id) => {
          if (id === "pc-b") return { url: `http://127.0.0.1:${pcB.port}`, token: "bridge-b-strong-owner-secret" };
          if (id === "legacy-b") return { url: `http://127.0.0.1:${legacyServer.port}`, token: "legacy-token" };
          return undefined;
        },
        ownWindowDrives: () => false,
        trackTerminal: () => () => {},
        list: () => [
          { id: "pc-b", kind: "ssh" },
          { id: "legacy-b", kind: "ssh" },
        ],
      };

      const revokedAccessOnA: Access = { level: "full", via: "device", role: "drive", device: dRevoked.device };
      const watchOnBAccessOnA: Access = { level: "full", via: "device", role: "drive", device: dWatchOnB.device };

      // (a) Device revoked on PC B alone is REJECTED when relaying through PC A (PC A does NOT borrow bridge-b-strong-owner-secret!).
      const revokedWsRes = await handleFapSocket(
        new Request("http://127.0.0.1/ws/fap?machine_id=pc-b", { headers: { authorization: `Device ${dRevoked.token}` } }),
        revokedAccessOnA,
        () => true,
        { machines, remoteEnabled: true },
      );
      expect(revokedWsRes).toBeDefined();
      expect([401, 403, 502]).toContain(revokedWsRes!.status);

      // Same for remote HTTP handoff through machine-api: device revoked on B is rejected 401 by PC B!
      const fakeManager = {
        endpoint: (id: string) => machines.endpoint(id),
        ownWindowDrives: () => false,
        trackTerminal: () => () => {},
        list: () => machines.list(),
        retryNow: () => {},
      } as unknown as MachineManager;
      const revokedHttpRes = await handleMachineRequest(
        new Request("http://127.0.0.1/api/machines/pc-b/fap/handoff-terminal", {
          method: "POST",
          headers: { origin: "http://127.0.0.1", "content-type": "application/json", "x-herdr-machine": "1", authorization: `Device ${dRevoked.token}` },
          body: JSON.stringify({ thread: "t-b", mode: "takeover" }),
        }),
        fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
        true, false, undefined, undefined, false,
        { relayHandoffEnabled: true, access: revokedAccessOnA },
      );
      expect(revokedHttpRes.status).toBe(401);
      expect(hubB.isWriteLocked("t-b")).toBe(false);

      // (b) Device with drive on PC A and watch on PC B gets PC B's read grant ONLY!
      let boundB: Parameters<Parameters<typeof handleFapSocket>[2]>[0] | undefined;
      const downgradeReply = await handleFapSocket(
        new Request("http://127.0.0.1/ws/fap?machine_id=pc-b", { headers: { authorization: `Device ${dWatchOnB.token}` } }),
        watchOnBAccessOnA,
        (socketOwner) => { boundB = socketOwner; return true; },
        { machines, remoteEnabled: true },
      );
      expect(downgradeReply).toBeUndefined();
      expect(boundB).toBeDefined();
      const bInbox: Record<string, unknown>[] = [];
      const bWaiters: Array<(msg: Record<string, unknown>) => void> = [];
      const nextB = () => new Promise<Record<string, unknown>>((resolve) => {
        const queued = bInbox.shift();
        if (queued !== undefined) resolve(queued);
        else bWaiters.push(resolve);
      });
      boundB!.bind({
        send(raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const w = bWaiters.shift();
          if (w !== undefined) w(parsed);
          else bInbox.push(parsed);
          return raw.length;
        },
        getBufferedAmount: () => 0,
        large: () => 0,
        close() {},
      });
      boundB!.message(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }));
      expect(await nextB()).toMatchObject({ id: 1, result: { access: "read", ops: ["thread_list", "thread_read"] } });
      boundB!.message(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t-b", prompt: "nope" } } }));
      expect(await nextB()).toMatchObject({ id: 2, error: { code: 102, data: { op: "thread_send" } } });
      boundB!.close();

      // (c) Legacy peer answering access: "operate" to a watch relay fails closed (error 101 + close 1008), NEVER rewrites operate -> read!
      let boundLegacy: Parameters<Parameters<typeof handleFapSocket>[2]>[0] | undefined;
      const legacyReply = await handleFapSocket(
        new Request("http://127.0.0.1/ws/fap?machine_id=legacy-b&mode=read"),
        { level: "full", via: "token", role: "drive" },
        (socketOwner) => { boundLegacy = socketOwner; return true; },
        { machines, remoteEnabled: true },
      );
      expect(legacyReply).toBeUndefined();
      const legacyInbox: Record<string, unknown>[] = [];
      const legacyWaiters: Array<(msg: Record<string, unknown>) => void> = [];
      const nextLegacy = () => new Promise<Record<string, unknown>>((resolve) => {
        const queued = legacyInbox.shift();
        if (queued !== undefined) resolve(queued);
        else legacyWaiters.push(resolve);
      });
      let resolveClosed: (code: number | undefined) => void = () => {};
      const legacyClosed = new Promise<number | undefined>((resolve) => { resolveClosed = resolve; });
      boundLegacy!.bind({
        send(raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const w = legacyWaiters.shift();
          if (w !== undefined) w(parsed);
          else legacyInbox.push(parsed);
          return raw.length;
        },
        getBufferedAmount: () => 0,
        large: () => 0,
        close(code) { resolveClosed(code); },
      });
      boundLegacy!.message(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }));
      expect(await nextLegacy()).toMatchObject({ id: 1, error: { code: 101 } });
      expect(await legacyClosed).toBe(1008);
    } finally {
      await legacyServer.stop(true);
      await pcB.stop();
      await pcA.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("hides and refuses handed-off panes (ovis.fap_owner_only) for open and portal visitors even with drive, while owner and ordinary panes stay unaffected (A2-1)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-a2-1-"));
    const snapshotFixture = {
      version: "0.1.23",
      protocol: 22,
      workspaces: [
        { workspace_id: "ws-1", label: "Work", number: 1, active_tab_id: "tab-ord", agent_status: "idle", focused: false, pane_count: 2, tab_count: 2 },
      ],
      tabs: [
        { tab_id: "tab-ord", workspace_id: "ws-1", label: "Ordinary", number: 1, agent_status: "idle", focused: false, pane_count: 1 },
        { tab_id: "tab-fap", workspace_id: "ws-1", label: "HandedOff", number: 2, agent_status: "idle", focused: false, pane_count: 1 },
      ],
      panes: [
        {
          pane_id: "pane-ordinary",
          terminal_id: "pane-ordinary",
          workspace_id: "ws-1",
          tab_id: "tab-ord",
          agent: "claude",
          agent_status: "idle",
          cwd: "/tmp/work",
          foreground_cwd: "/tmp/work",
          title: "ordinary",
          terminal_title: "ordinary",
          label: null,
          focused: false,
          revision: 1,
        },
        {
          pane_id: "pane-handoff",
          terminal_id: "pane-handoff",
          workspace_id: "ws-1",
          tab_id: "tab-fap",
          agent: "claude",
          agent_status: "idle",
          cwd: "/tmp/work",
          foreground_cwd: "/tmp/work",
          title: "secret-fap",
          terminal_title: "secret-fap",
          label: null,
          focused: false,
          revision: 1,
          fap_owner_only: true as const,
          fap_thread: "thr-secret",
          fap_handoff_mode: "co-attach",
        },
      ],
      layouts: [
        { workspace_id: "ws-1", tab_id: "tab-ord", area: { x: 0, y: 0, width: 100, height: 100 }, focused_pane_id: "pane-ordinary", panes: [{ pane_id: "pane-ordinary", focused: true, rect: { x: 0, y: 0, width: 100, height: 100 } }], splits: [], zoomed: false },
        { workspace_id: "ws-1", tab_id: "tab-fap", area: { x: 0, y: 0, width: 100, height: 100 }, focused_pane_id: "pane-handoff", panes: [{ pane_id: "pane-handoff", focused: true, rect: { x: 0, y: 0, width: 100, height: 100 } }], splits: [], zoomed: false },
      ],
      agents: [
        { pane_id: "pane-ordinary", terminal_id: "pane-ordinary", workspace_id: "ws-1", tab_id: "tab-ord", agent: "claude", agent_status: "idle", focused: false, revision: 1 },
        { pane_id: "pane-handoff", terminal_id: "pane-handoff", workspace_id: "ws-1", tab_id: "tab-fap", agent: "claude", agent_status: "idle", focused: false, revision: 1 },
      ],
      focused_workspace_id: null,
      focused_tab_id: null,
      focused_pane_id: null,
    };

    const snapSpy = spyOn(herdrClient, "sessionSnapshot").mockResolvedValue(snapshotFixture as never);
    const readSpy = spyOn(herdrClient, "paneRead").mockResolvedValue({ format: "text", lines: ["ok"], source: "recent", total_lines: 1 } as never);
    const subSpy = spyOn(herdrClient, "subscribeEvents").mockImplementation((_subs, handlers) => {
      queueMicrotask(() => handlers.onStarted?.());
      return { close() {} };
    });

    // Server configured with Portal sign-in granting "drive" role to portal visitors + owner token.
    const aclApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "portal-state"),
      token: "owner-secret",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      herdrIdentity: () => "herdr-a2-1",
      portal: {
        authorize: () => {},
        resume: async () => {},
        shutdown: async () => {},
        vouches: (proof: string | null) => proof === "portal-proof-ok",
        serves: () => true,
        roleFor: () => "drive",
      } as never,
    });
    // Open-LAN server (no token, ungated) where a non-loopback / forwarded Host enters via "open".
    const openApp = createServer({
      port: 0,
      hostname: "0.0.0.0",
      stateDir: join(tmp, "open-state"),
      token: "",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      herdrIdentity: () => "herdr-a2-1",
    });

    const portalOrigin = `http://127.0.0.1:${aclApp.port}`;
    const portalHeaders = {
      origin: portalOrigin,
      "x-portal-proof": "portal-proof-ok",
      "x-portal-user": "guest-link",
      "x-portal-auth": "credential",
    };
    const ownerHeaders = {
      origin: portalOrigin,
      authorization: "Bearer owner-secret",
    };

    try {
      // 1. Portal drive visitor: GET /api/session hides pane-handoff and keeps pane-ordinary.
      const portalSession = await fetch(`${portalOrigin}/api/session`, { headers: portalHeaders });
      expect(portalSession.status).toBe(200);
      const portalSnap = (await portalSession.json() as { snapshot: { panes: Array<{ pane_id: string }>; agents: Array<{ pane_id: string }> } }).snapshot;
      expect(portalSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary"]);
      expect(portalSnap.agents.map((a) => a.pane_id)).toEqual(["pane-ordinary"]);

      // 2. Owner sees BOTH pane-ordinary and pane-handoff in GET /api/session.
      const ownerSession = await fetch(`${portalOrigin}/api/session`, { headers: ownerHeaders });
      expect(ownerSession.status).toBe(200);
      const ownerSnap = (await ownerSession.json() as { snapshot: { panes: Array<{ pane_id: string }> } }).snapshot;
      expect(ownerSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary", "pane-handoff"]);

      // 3. Portal drive visitor is refused 403 owner_only on EVERY pane HTTP route for pane-handoff.
      const blockedRequests: Array<Promise<Response>> = [
        fetch(`${portalOrigin}/api/pane/read?pane_id=pane-handoff`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/pane/conversation?pane_id=pane-handoff`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/pane/prompt?pane_id=pane-handoff`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/pane/input`, { method: "POST", headers: { ...portalHeaders, "content-type": "application/json" }, body: JSON.stringify({ pane_id: "pane-handoff", text: "hi" }) }),
        fetch(`${portalOrigin}/api/pane/keys`, { method: "POST", headers: { ...portalHeaders, "content-type": "application/json" }, body: JSON.stringify({ pane_id: "pane-handoff", keys: ["Enter"] }) }),
        fetch(`${portalOrigin}/api/pane/resize`, { method: "POST", headers: { ...portalHeaders, "content-type": "application/json" }, body: JSON.stringify({ pane_id: "pane-handoff", direction: "right", amount: 5 }) }),
        fetch(`${portalOrigin}/api/pane/close`, { method: "POST", headers: { ...portalHeaders, "content-type": "application/json" }, body: JSON.stringify({ pane_id: "pane-handoff" }) }),
        fetch(`${portalOrigin}/api/pane/split`, { method: "POST", headers: { ...portalHeaders, "content-type": "application/json" }, body: JSON.stringify({ pane_id: "pane-handoff", direction: "right" }) }),
      ];
      for (const req of blockedRequests) {
        const res = await req;
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ error: { code: "owner_only" } });
      }

      // Ordinary pane stays accessible to portal drive visitor AND pane-handoff stays accessible to owner.
      const portalOrdRead = await fetch(`${portalOrigin}/api/pane/read?pane_id=pane-ordinary`, { headers: portalHeaders });
      expect(portalOrdRead.status).toBe(200);
      const ownerHandoffRead = await fetch(`${portalOrigin}/api/pane/read?pane_id=pane-handoff`, { headers: ownerHeaders });
      expect(ownerHandoffRead.status).toBe(200);

      // 4. Portal drive visitor over /ws: initial snapshot hides pane-handoff; attach/input/submit targeting pane-handoff get owner_only error.
      const Socket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
      const ws = new Socket(`ws://127.0.0.1:${aclApp.port}/ws`, { headers: portalHeaders });
      const frames: Record<string, unknown>[] = [];
      const frameWaiters: Array<(f: Record<string, unknown>) => void> = [];
      ws.addEventListener("message", (ev) => {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        const waiter = frameWaiters.shift();
        if (waiter !== undefined) waiter(parsed);
        else frames.push(parsed);
      });
      const nextFrame = () => new Promise<Record<string, unknown>>((resolve) => {
        const queued = frames.shift();
        if (queued !== undefined) resolve(queued);
        else frameWaiters.push(resolve);
      });
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", () => reject(new Error("portal ws failed")), { once: true });
      });

      const nextMatching = async (predicate: (f: Record<string, unknown>) => boolean) => {
        while (true) {
          const f = await nextFrame();
          if (predicate(f)) return f;
        }
      };

      const snapshotFrame = await nextMatching((f) => f["type"] === "snapshot");
      const wsSnap = snapshotFrame["snapshot"] as { panes: Array<{ pane_id: string }> };
      expect(wsSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary"]);

      ws.send(JSON.stringify({ type: "attach", pane_id: "pane-handoff", cols: 80, rows: 24 }));
      expect(await nextMatching((f) => f["type"] === "error")).toMatchObject({ type: "error", code: "owner_only", pane_id: "pane-handoff" });

      ws.send(JSON.stringify({ type: "input", id: 7, pane_id: "pane-handoff", text: "rm -rf" }));
      expect(await nextMatching((f) => f["type"] === "error")).toMatchObject({ type: "error", code: "owner_only", pane_id: "pane-handoff" });
      expect(await nextMatching((f) => f["type"] === "input-result")).toMatchObject({ type: "input-result", id: 7, pane_id: "pane-handoff", ok: false, code: "owner_only" });

      ws.send(JSON.stringify({ type: "submit", id: "sub-1", pane_id: "pane-handoff", text: "sneak" }));
      expect(await nextMatching((f) => f["type"] === "error")).toMatchObject({ type: "error", code: "owner_only", pane_id: "pane-handoff" });
      ws.close();

      // 5. Open-LAN visitor (via: "open", role: "drive") also cannot see or read pane-handoff.
      const openOrigin = `http://127.0.0.1:${openApp.port}`;
      const openHeaders = { origin: openOrigin, "x-forwarded-for": "192.168.1.55" };
      const openSess = await fetch(`${openOrigin}/api/session`, { headers: openHeaders });
      expect(openSess.status).toBe(200);
      const openSnap = (await openSess.json() as { snapshot: { panes: Array<{ pane_id: string }> } }).snapshot;
      expect(openSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary"]);

      const openRead = await fetch(`${openOrigin}/api/pane/read?pane_id=pane-handoff`, { headers: openHeaders });
      expect(openRead.status).toBe(403);
      expect(await openRead.json()).toMatchObject({ error: { code: "owner_only" } });
    } finally {
      await openApp.stop();
      await aclApp.stop();
      subSpy.mockRestore();
      readSpy.mockRestore();
      snapSpy.mockRestore();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("serializes concurrent takeovers + co-attach atomically, shares locks across selector aliases, binds post-launch failures, and survives simulated Ovis restart (A1-4, A1-5, A2-3, A2-5)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-atomic-"));
    const canonicalId = "00000000-0000-7000-8000-00000000cc01";
    const lockStatePath = join(tmp, "fap-handoff-locks.json");

    let releaseInterrupt: () => void = () => {};
    let markInterruptStarted: () => void = () => {};
    const interruptStarted = new Promise<void>((resolve) => { markInterruptStarted = resolve; });
    const interruptGate = new Promise<void>((resolve) => { releaseInterrupt = resolve; });

    const makeLink = () => {
      const link: Link = {
        async hello() {
          return {
            link: 1,
            ops: ["thread_list", "thread_read", "thread_send", "thread_interrupt"],
            access: "operate",
            preset_ceiling: "auto",
            host_id: "00000000-0000-4000-8000-00000000fa55",
            skill_head: "test",
          };
        },
        async call(op, params): Promise<Result> {
          const thread = (params as Record<string, unknown>)["thread"] as string | undefined;
          if (op === "thread_read" && (thread === canonicalId || thread === "friendly-alias" || thread === "00000000-0000-7000")) {
            return {
              kind: "ok",
              thread: {
                thread: canonicalId,
                name: "friendly-alias",
                harness: "codex",
                surface: "app-server",
                socket_url: "unix:///tmp/codex.sock",
                session_id: "sess-cc01",
                cwd: "/tmp/proj",
                status: "running",
              },
            } as Result;
          }
          if (op === "thread_interrupt") {
            markInterruptStarted();
            await interruptGate;
            return { kind: "ok", interrupted: true };
          }
          if (op === "thread_send") return { kind: "ok", thread: canonicalId, turn_id: "turn-after" };
          return { kind: "ok" };
        },
        subscribe(): AsyncIterable<Delivered> {
          return { async *[Symbol.asyncIterator]() { yield { kind: "cursor", seq: 0 }; yield { kind: "idle" }; } };
        },
        async close() {},
      };
      return link;
    };

    try {
      const hub1 = createThreadHub(makeLink(), { lockStatePath });
      const origin = "http://127.0.0.1:7317";
      const owner: Access = { level: "full", via: "token", role: "drive" };
      let launches = 0;
      const launchTerminal = async (req: HandoffLaunchRequest) => {
        launches += 1;
        expect(req.plan.labels["ovis.fap_thread"]).toBe(canonicalId);
        expect(req.plan.labels["ovis.fap_owner_only"]).toBe("1");
        return { workspaceId: "ws-1", tabId: "tab-1", paneId: `pane-${launches}` };
      };

      // 1. Start takeover #1 via alias "friendly-alias" — pauses in thread_interrupt after atomic reservation.
      const takeover1 = handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "friendly-alias", mode: "takeover" }),
        }),
        owner,
        { hub: hub1, featureEnabled: true, launchTerminal },
      );

      await interruptStarted;

      // 2. While takeover #1 is in-flight: concurrent takeover #2 (by UUID), concurrent co-attach, AND web thread_send ALL fail with writes_held!
      const [takeover2, coAttach, webWrite] = await Promise.all([
        handleFapHandoffTerminal(
          new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({ thread: canonicalId, mode: "takeover" }),
          }),
          owner,
          { hub: hub1, featureEnabled: true, launchTerminal },
        ),
        handleFapHandoffTerminal(
          new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({ thread: canonicalId, mode: "co-attach" }),
          }),
          owner,
          { hub: hub1, featureEnabled: true, launchTerminal },
        ),
        hub1.call("thread_send", { thread: "00000000-0000-7000", prompt: "mid-takeover" }),
      ]);

      expect(takeover2.status).toBe(409);
      expect(await takeover2.json()).toMatchObject({ error: { code: "writes_held" } });
      expect(coAttach.status).toBe(409);
      expect(await coAttach.json()).toMatchObject({ error: { code: "writes_held" } });
      expect(webWrite).toMatchObject({ kind: "error", error: { code: "writes_held" } });

      // Complete takeover #1 -> ONLY 1 pane launched!
      releaseInterrupt();
      const res1 = await takeover1;
      expect(res1.status).toBe(200);
      expect(launches).toBe(1);
      expect(hub1.lockedPaneOf(canonicalId)).toBe("pane-1");
      await hub1.close();

      // 3. Simulated Ovis restart: fresh ThreadHub reads lockStatePath and still blocks writes across UUID + alias + prefix!
      const hub2 = createThreadHub(makeLink(), { lockStatePath });
      expect(hub2.lockedPaneOf(canonicalId)).toBe("pane-1");
      expect(await hub2.call("thread_send", { thread: canonicalId, prompt: "after restart" })).toMatchObject({
        kind: "error",
        error: { code: "writes_held", details: { pane_id: "pane-1" } },
      });
      expect(await hub2.call("thread_send", { thread: "friendly-alias", prompt: "alias after restart" })).toMatchObject({
        kind: "error",
        error: { code: "writes_held", details: { pane_id: "pane-1" } },
      });

      // Explicit release clears lock and records tombstone; reconciling live pane-1 does NOT re-lock it.
      const relRes = await handleFapReleaseHandoff(
        new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "friendly-alias", paneId: "pane-1" }),
        }),
        owner,
        hub2,
        false,
        { featureEnabled: true },
      );
      expect(relRes.status).toBe(200);
      expect(await relRes.json()).toEqual({ ok: true, released: true });
      hub2.reconcileLivePanes([{ pane_id: "pane-1", fap_thread: canonicalId, fap_handoff_mode: "takeover" }]);
      expect(hub2.isWriteLocked(canonicalId)).toBe(false);

      // 4. Post-launch layout failure (layout_not_saved) binds lock to the already-launched pane instead of dropping it!
      const postLaunchRes = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: canonicalId, mode: "takeover" }),
        }),
        owner,
        {
          hub: hub2,
          featureEnabled: true,
          launchTerminal: async () => {
            throw new herdrClient.HerdrError("layout_not_saved", "pane pane-stray started, but could not be placed right of pane-0");
          },
        },
      );
      expect(postLaunchRes.status).toBeGreaterThanOrEqual(400);
      expect(hub2.lockedPaneOf(canonicalId)).toBe("pane-stray");
      await hub2.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
