import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Delivered, Json, Link, Result, SubscribeParams } from "../../../packages/fap-link/link.ts";
import * as herdrClient from "../herdr/client.ts";
import { createServer, type ServerInstance } from "../index.ts";
import * as runtimeCapabilities from "../runtime/capabilities.ts";
import type { Access } from "../services/access/access.ts";
import { hostBridge } from "../services/fap/bridge.ts";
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
let watch = "";
let drive = { id: "", token: "" };

type Caller = "signed out" | "watch" | "drive" | "owner";
const CALLERS: readonly Caller[] = ["signed out", "watch", "drive", "owner"];
const authorization = (caller: Caller): Record<string, string> =>
  caller === "signed out" ? {} : { authorization: caller === "owner" ? "Bearer owner-token" : `Device ${caller === "watch" ? watch : drive.token}` };

beforeAll(() => {
  process.env["OVIS_FAP_LINK_COMMAND"] = JSON.stringify([process.execPath, fake]);
  // the fake counts its starts here, so "the same child" in a test below is a fact and not a default
  process.env["FAKE_STATE"] = join(stateDir, "fake-starts");
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "owner-token", tailscaleOwner: null, machines: false, sidecar: false });
  const store = app.context.services.devices;
  // a first pairing is confirmed by its first use; one left unconfirmed is dropped by the next pairing
  const watching = store.pair(store.startPairing().code, "Watch", "watch");
  if (watching === null) throw new Error("the watch device did not pair");
  store.match(watching.token);
  watch = watching.token;
  const driving = store.pair(store.startPairing().code, "Drive", "drive");
  if (driving === null) throw new Error("the drive device did not pair");
  store.match(driving.token);
  drive = { id: driving.device.id, token: driving.token };
});
afterAll(async () => {
  await hostBridge().close();
  await app?.stop();
  delete process.env["OVIS_FAP_LINK_COMMAND"];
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
  it("refuses signed out 401 and open/portal 403 owner_only; watch gets read mode; drive and owner get operate (or read with ?mode=read)", async () => {
    expect(await upgradeAnswer("/ws/fap", "signed out")).toEqual({ status: 401, code: "unauthorized" });
    expect(fapRefusal({ level: "full", via: "open", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "watch" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapSessionMode({ level: "full", via: "device", role: "watch" })).toBe("read");
    expect(fapSessionMode({ level: "full", via: "token", role: "drive" }, new URL("http://127.0.0.1/ws/fap?mode=read"))).toBe("read");

    const watchWs = await connect("/ws/fap", "watch");
    expect(watchWs).not.toBeNull();
    if (watchWs !== null) {
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "read", ops: ["thread_list"] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }))
        .toMatchObject({ id: 2, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_send", params: { thread: "t1", prompt: "hi" } } }))
        .toMatchObject({ id: 3, error: { code: 102, data: { op: "thread_send" } } });
      watchWs.close();
    }

    const ownerReadWs = await connect("/ws/fap?mode=read", "owner");
    expect(ownerReadWs).not.toBeNull();
    if (ownerReadWs !== null) {
      expect(await ask(ownerReadWs, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { access: "read", ops: ["thread_list"] } });
      expect(await ask(ownerReadWs, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t1", prompt: "hi" } } }))
        .toMatchObject({ id: 2, error: { code: 102, data: { op: "thread_send" } } });
      ownerReadWs.close();
    }

    for (const caller of ["drive", "owner"] as const) {
      const ws = await connect("/ws/fap", caller);
      expect(ws).not.toBeNull();
      if (ws === null) continue;
      expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "operate", ops: ["thread_create", "thread_list", "thread_send"] } });
      expect(await ask(ws, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }))
        .toMatchObject({ id: 2, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });
      ws.close();
    }
  });

  it("refuses another origin 403 and another PC 400 when machines are disabled", async () => {
    expect(await upgradeAnswer("/ws/fap", "owner", { origin: "https://elsewhere.example" })).toEqual({ status: 403 });
    expect(await upgradeAnswer("/ws/fap?machine_id=other-pc", "owner")).toEqual({ status: 400, code: "unsupported" });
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

    const hcReply = await handleFapSocket(new Request("http://127.0.0.1/ws/fap?machine_id=hc-proxy"), owner, () => true, { machines });
    expect(hcReply?.status).toBe(400);
    expect(await hcReply?.json()).toMatchObject({ error: { code: "unsupported" } });

    const offlineReply = await handleFapSocket(new Request("http://127.0.0.1/ws/fap?machine_id=offline-ssh"), owner, () => true, { machines });
    expect(offlineReply?.status).toBe(502);
    expect(await offlineReply?.json()).toMatchObject({ error: { code: "disconnected" } });

    const windowReply = await handleFapSocket(new Request("http://127.0.0.1/ws/fap?machine_id=window-only"), owner, () => true, { machines, windowCredential: false });
    expect(windowReply?.status).toBe(403);

    // Real end-to-end relay against the running local server in readOnly (watch) mode.
    let boundOwner: Parameters<Parameters<typeof handleFapSocket>[2]>[0] | undefined;
    let upgradedReadOnly: boolean | undefined;
    const relayReply = await handleFapSocket(
      new Request("http://127.0.0.1/ws/fap?machine_id=remote-ssh"),
      watchAccess,
      (socketOwner, readOnly) => { boundOwner = socketOwner; upgradedReadOnly = readOnly; return true; },
      { machines },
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
    expect(await nextMsg()).toMatchObject({ id: 1, result: { access: "read", ops: ["thread_list"] } });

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
        true,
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
        false,
      );
      expect(nonOwnerReleaseRes.status).toBe(403);
      expect(await nonOwnerReleaseRes.json()).toMatchObject({ error: { code: "owner_only" } });
      expect(hub.isWriteLocked("t-remote")).toBe(true);

      const ownerReleaseRes = await handleMachineRequest(
        makeMachinePost("fap/release-handoff", { thread: "t-remote" }),
        fakeManager, undefined, undefined, false, undefined, undefined, undefined, undefined,
        true,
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
            "ovis.opener": "sdk",
          },
        },
      ]);
    } finally {
      splitSpy.mockRestore();
      capSpy.mockRestore();
    }
  });
});
