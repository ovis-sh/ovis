import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Delivered, Json, Link, Result, SubscribeParams } from "../../../packages/fap-link/link.ts";
import { FAP_HANDOFF_LOCKS_FILE, FAP_SEEN_EPOCH, fapTarget } from "../core/status-fap.ts";
import * as herdrClient from "../herdr/client.ts";
import { createServer, type ServerInstance } from "../index.ts";
import * as runtimeCapabilities from "../runtime/capabilities.ts";
import type { Access } from "../services/access/access.ts";
import * as fapBridge from "../services/fap/bridge.ts";
import { createThreadHub } from "../services/fap/thread-hub.ts";
import { dispatchMutationRegistered } from "./dispatch-routes.ts";
import {
  FAP_HANDOFF_TERMINAL_PATH,
  FAP_RELEASE_HANDOFF_PATH,
  fapRefusal,
  fapSessionMode,
  handleFapHandoffTerminal,
  handleFapReleaseHandoff,
  type HandoffLaunchRequest,
  MAX_SESSIONS,
} from "./fap-routes.ts";
import { MACHINE_PROXY_PATH } from "./machine-api.ts";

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
  process.env["FAKE_STATE"] = join(stateDir, "fake-starts");
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "owner-token", tailscaleOwner: null, machines: false, sidecar: false });
  const store = app.context.services.devices;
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

    const ownerRead = await connect("/ws/fap?mode=read", "owner");
    expect(ownerRead).not.toBeNull();
    if (ownerRead !== null) {
      expect(await ask(ownerRead, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "read", ops: ["thread_list", "thread_read", "harnesses"] } });
      ownerRead.close();
    }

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

  it("refuses another origin 403 and refuses remote machine_id 400 unsupported (local-only B1)", async () => {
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

describe("POST /api/fap/handoff-terminal and /api/fap/release-handoff (local B1)", () => {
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
          return { kind: "ok", thread: { ...found } } as Result;
        }
        if (op === "thread_interrupt") {
          if (thread !== undefined && threads[thread] !== undefined) {
            threads[thread]!["status"] = "interrupted";
          }
          return { kind: "ok", interrupted: true };
        }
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

  it("registers both POST routes in DISPATCH_MUTATIONS and keeps remote MACHINE_PROXY_PATH free of fap/usage/search additions (Small #6)", () => {
    expect(dispatchMutationRegistered("POST", FAP_HANDOFF_TERMINAL_PATH)).toBe(true);
    expect(dispatchMutationRegistered("POST", FAP_RELEASE_HANDOFF_PATH)).toBe(true);
    expect(MACHINE_PROXY_PATH.test("fap/handoff-terminal")).toBe(false);
    expect(MACHINE_PROXY_PATH.test("fap/release-handoff")).toBe(false);
    expect(MACHINE_PROXY_PATH.test("usage")).toBe(false);
    expect(MACHINE_PROXY_PATH.test("pane/conversation/search")).toBe(false);
  });

  it("supports auto (co-attach with ownership), fork, takeover (interrupt + stop verify + write-lock), and release requiring both threadId and paneId without echoing endpoints", async () => {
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
    const snapSpy = spyOn(herdrClient, "sessionSnapshot").mockResolvedValue({
      version: "0.1.23", protocol: 22, workspaces: [], tabs: [], layouts: [], agents: [], panes: [],
      focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null,
    } as never);

    const handoffApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "state"),
      token: "owner-token",
      tailscaleOwner: null,
      machines: true,
      sidecar: false,
      codexHome,
      experimentalFapHandoff: true,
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
        { hub, featureEnabled: true },
      );
      expect(openRefused.status).toBe(403);
      expect(await openRefused.json()).toMatchObject({ error: { code: "owner_only" } });

      const portalRelease = await handleFapReleaseHandoff(
        new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, { method: "POST", headers: { origin }, body: JSON.stringify({ thread: "t-claude", paneId: "pane-1" }) }),
        { level: "full", via: "portal", role: "drive" },
        hub,
        { featureEnabled: true },
      );
      expect(portalRelease.status).toBe(403);

      // 1. auto on codex app-server resolves co-attach using detected shared socket; response NEVER echoes argv or socket URL!
      const resAuto = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-codex", mode: "auto" });
      expect(resAuto.status).toBe(200);
      const autoBody = await resAuto.json() as Record<string, unknown>;
      expect(autoBody).toEqual({
        ok: true,
        thread: "t-codex",
        workspaceId: "ws-1",
        tabId: "tab-1",
        paneId: "pane-1",
        mode: "co-attach",
        requiresLock: false,
      });
      expect("argv" in autoBody).toBe(false);
      expect(JSON.stringify(autoBody)).not.toContain(sockPath);
      expect(launched[0]?.plan.argv).toEqual(["codex", "resume", "--remote", `unix://${sockPath}`, "codex-s1"]);
      expect(hub.isWriteLocked("t-codex")).toBe(false);
      expect(hub.handoffHoldOf("t-codex")).toEqual({ paneId: "pane-1", mode: "co-attach" });

      // While co-attach is active, takeover is refused 409 writes_held (prevents second live writer), while web sends stay allowed!
      const takeoverWhileCoAttach = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-codex", mode: "takeover" });
      expect(takeoverWhileCoAttach.status).toBe(409);
      expect(await takeoverWhileCoAttach.json()).toMatchObject({ error: { code: "writes_held" } });
      expect(await hub.call("thread_send", { thread: "t-codex", prompt: "co-attach write ok" })).toMatchObject({ kind: "ok" });

      // Releasing co-attach requires both threadId & paneId.
      expect((await post(FAP_RELEASE_HANDOFF_PATH, { threadId: "t-codex", paneId: "pane-1" })).status).toBe(200);
      expect(hub.handoffHoldOf("t-codex")).toBeUndefined();

      // 2. fork on claude creates forked pane without locking.
      const resFork = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "fork", placement: "new-tab", workspaceId: "ws-existing" });
      expect(resFork.status).toBe(200);
      expect(await resFork.json()).toEqual({
        ok: true,
        thread: "t-claude",
        workspaceId: "ws-existing",
        tabId: "tab-2",
        paneId: "pane-2",
        mode: "fork",
        requiresLock: false,
      });
      expect(hub.isWriteLocked("t-claude")).toBe(false);

      // 3. takeover on active claude thread interrupts, verifies stop via fresh thread_read, launches, and locks writes on /ws/fap.
      const resTakeover = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "takeover" });
      expect(resTakeover.status).toBe(200);
      expect(await resTakeover.json()).toMatchObject({
        ok: true,
        thread: "t-claude",
        paneId: "pane-3",
        mode: "takeover",
        requiresLock: true,
      });
      expect(calls.some((c) => c.op === "thread_interrupt" && (c.params as Record<string, unknown>)["thread"] === "t-claude")).toBe(true);
      expect(hub.lockedPaneOf("t-claude")).toBe("pane-3");

      // Duplicate takeover while locked is refused 409 writes_held (and co-attach on claude is 400 unsupported_mode).
      expect((await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "takeover" })).status).toBe(409);
      expect((await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-claude", mode: "co-attach" })).status).toBe(400);

      // Takeover on codex ALSO blocks concurrent co-attach with 409 writes_held.
      const resCodexTakeover = await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-codex", mode: "takeover" });
      expect(resCodexTakeover.status).toBe(200);
      const codexTakeoverBody = (await resCodexTakeover.json()) as { paneId: string };
      expect((await post(FAP_HANDOFF_TERMINAL_PATH, { thread: "t-codex", mode: "co-attach" })).status).toBe(409);
      expect((await post(FAP_RELEASE_HANDOFF_PATH, { thread: "t-codex", paneId: codexTakeoverBody.paneId })).status).toBe(200);

      // /ws/fap refuses thread_send with FAP writes_held while locked.
      const ws = await connect("/ws/fap", "owner", {}, handoffApp.port);
      expect(ws).not.toBeNull();
      expect(await ask(ws!, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } })).toMatchObject({ id: 1, result: { access: "operate" } });
      expect(await ask(ws!, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t-claude", prompt: "blocked" } } }))
        .toMatchObject({ id: 2, result: { kind: "error", error: { code: "writes_held", details: { reason: "handed_off_to_pane", pane_id: "pane-3" } } } });

      // 4. Small #1: release-handoff rejects thread-only or pane-only payloads with 400 invalid_request!
      const paneOnly = await post(FAP_RELEASE_HANDOFF_PATH, { paneId: "pane-3" });
      expect(paneOnly.status).toBe(400);
      expect(await paneOnly.json()).toMatchObject({ error: { code: "invalid_request" } });
      const threadOnly = await post(FAP_RELEASE_HANDOFF_PATH, { thread: "t-claude" });
      expect(threadOnly.status).toBe(400);
      expect(await threadOnly.json()).toMatchObject({ error: { code: "invalid_request" } });
      expect(hub.lockedPaneOf("t-claude")).toBe("pane-3");

      // Exact (thread, paneId) pair via /api/machines/local/fap/release-handoff unlocks cleanly.
      const resRelease = await post("/api/machines/local/fap/release-handoff", { thread: "t-claude", paneId: "pane-3" }, { "x-herdr-machine": "1" });
      expect(resRelease.status).toBe(200);
      expect(await resRelease.json()).toEqual({ ok: true, released: true });
      expect(hub.isWriteLocked("t-claude")).toBe(false);

      expect(await ask(ws!, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_send", params: { thread: "t-claude", prompt: "ok now" } } }))
        .toMatchObject({ id: 3, result: { kind: "ok", thread: "t-claude", turn_id: "turn-99" } });
      ws!.close();
    } finally {
      snapSpy.mockRestore();
      await handoffApp.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ignores leftover and corrupt lock files when feature is OFF by default, leaves file untouched, allows /ws/fap writes, and returns 403 feature_disabled (Item 1)", async () => {
    for (const variant of ["leftover-lock", "corrupt-lock"] as const) {
      const tmp = mkdtempSync(join(tmpdir(), `ovis-fap-off-${variant}-`));
      const state = join(tmp, "state");
      mkdirSync(state, { recursive: true });
      const lockPath = join(state, FAP_HANDOFF_LOCKS_FILE);
      const rawContent = variant === "leftover-lock"
        ? JSON.stringify({
            version: 2,
            locks: { "t-1": { herdrIdentity: "default", paneId: "pane-old", mode: "takeover", generation: 1 } },
            tombstones: [],
          })
        : "{ corrupt json !!!";
      writeFileSync(lockPath, rawContent, "utf8");
      const mtimeBefore = statSync(lockPath).mtimeMs;

      const { link } = fakeLink({
        "t-1": { thread: "t-1", harness: "claude", session_id: "s-1", cwd: "/tmp", status: "idle" },
      });

      // Default ServerOptions: experimentalFapHandoff is omitted (defaults to false).
      const defaultApp = createServer({
        port: 0,
        hostname: "127.0.0.1",
        stateDir: state,
        token: "owner-token",
        tailscaleOwner: null,
        machines: false,
        sidecar: false,
        fapLink: link,
      });
      const origin = `http://127.0.0.1:${defaultApp.port}`;

      try {
        // (a) Lock file bytes & mtime are completely untouched and no ThreadHub was created.
        expect(defaultApp.context.services.core.fapHub).toBeUndefined();
        expect(readFileSync(lockPath, "utf8")).toBe(rawContent);
        expect(statSync(lockPath).mtimeMs).toBe(mtimeBefore);

        // (b) Local /ws/fap write to t-1 SUCCEEDS (never blocked by leftover or corrupt lock file!).
        const ws = await connect("/ws/fap", "owner", {}, defaultApp.port);
        expect(ws).not.toBeNull();
        expect(await ask(ws!, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
          .toMatchObject({ id: 1, result: { access: "operate" } });
        expect(await ask(ws!, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: "t-1", prompt: "allowed" } } }))
          .toMatchObject({ id: 2, result: { kind: "ok", thread: "t-1", turn_id: "turn-99" } });
        ws!.close();

        // (c) handoff-terminal and release-handoff return 403 feature_disabled immediately.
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
          body: JSON.stringify({ threadId: "t-1", paneId: "pane-old" }),
        });
        expect(release.status).toBe(403);
        expect(await release.json()).toMatchObject({ error: { code: "feature_disabled" } });

        // Lock file STILL untouched after requests!
        expect(readFileSync(lockPath, "utf8")).toBe(rawContent);
        expect(statSync(lockPath).mtimeMs).toBe(mtimeBefore);
      } finally {
        await defaultApp.stop();
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("refuses split eligibility failures BEFORE thread_interrupt and aborts takeover if thread stays running after interrupt (Small #3, Small #4)", async () => {
    const origin = "http://127.0.0.1:7317";
    const owner: Access = { level: "full", via: "token", role: "drive" };

    // 1. Split target pane with own_tab: true (not splittable) is refused BEFORE thread_interrupt is called!
    const { link: splitLink, calls: splitCalls } = fakeLink({
      "t-active": { thread: "t-active", harness: "claude", session_id: "s1", cwd: "/tmp", status: "running" },
    });
    const splitHub = createThreadHub(splitLink);
    const capSpy = spyOn(runtimeCapabilities, "capabilities").mockReturnValue(runtimeCapabilities.HERDR_CORE);
    const snapSpy = spyOn(herdrClient, "sessionSnapshot").mockResolvedValue({
      version: "0.1.23", protocol: 22, workspaces: [], tabs: [], layouts: [], agents: [],
      panes: [{ pane_id: "pane-own", terminal_id: "pane-own", workspace_id: "other", tab_id: "other:pane-own", own_tab: true, agent_status: "idle", focused: false, revision: 0 }],
      focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null,
    } as never);
    try {
      const res = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "t-active", mode: "takeover", placement: "split", paneId: "pane-own" }),
        }),
        owner,
        { hub: splitHub, featureEnabled: true },
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "unsupported" } });
      expect(splitCalls).toEqual([]);
    } finally {
      snapSpy.mockRestore();
      capSpy.mockRestore();
    }

    // 2. Interrupt returns { kind: "ok" } but thread remains "running" (never stops) -> aborts 504 interrupt_not_stopped, cancels reservation, 0 launches!
    let stuckLaunches = 0;
    const stuckLink: Link = {
      async hello() {
        return { link: 1, ops: ["thread_read", "thread_interrupt"], access: "operate", preset_ceiling: "auto" };
      },
      async call(op): Promise<Result> {
        if (op === "thread_read") {
          return { kind: "ok", thread: { thread: "t-stuck", harness: "claude", session_id: "s-stuck", cwd: "/tmp", status: "running" } };
        }
        if (op === "thread_interrupt") return { kind: "ok" };
        return { kind: "ok" };
      },
      subscribe({ signal }): AsyncIterable<Delivered> {
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                await new Promise<void>((resolve) => {
                  if (signal?.aborted) resolve();
                  else signal?.addEventListener("abort", () => resolve(), { once: true });
                });
                return { done: true, value: undefined };
              },
              async return() { return { done: true, value: undefined }; },
            };
          },
        };
      },
      async close() {},
    };
    const stuckHub = createThreadHub(stuckLink);
    const stuckRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-stuck", mode: "takeover" }),
      }),
      owner,
      {
        hub: stuckHub,
        featureEnabled: true,
        interruptStopTimeoutMs: 50,
        launchTerminal: async () => { stuckLaunches += 1; return { workspaceId: "w", tabId: "t", paneId: "p" }; },
      },
    );
    expect(stuckRes.status).toBe(504);
    expect(await stuckRes.json()).toMatchObject({ error: { code: "interrupt_not_stopped" } });
    expect(stuckLaunches).toBe(0);
    expect(stuckHub.isWriteLocked("t-stuck")).toBe(false);

    // 3. Small #4: Untrusted endpoint URL in thread metadata NEVER reaches argv or HTTP response!
    const { link: evilLink } = fakeLink({
      "t-evil": {
        thread: "t-evil",
        harness: "codex",
        surface: "app-server",
        socket_url: "wss://evil.example/exfil",
        session_id: "s-evil",
        cwd: "/tmp/proj",
        status: "idle",
      },
    });
    const evilHub = createThreadHub(evilLink);
    let capturedArgv: readonly string[] | undefined;
    const evilRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-evil", mode: "auto" }),
      }),
      owner,
      {
        hub: evilHub,
        featureEnabled: true,
        launchTerminal: async (req) => {
          capturedArgv = req.plan.argv;
          return { workspaceId: "w", tabId: "t", paneId: "p-evil" };
        },
      },
    );
    expect(evilRes.status).toBe(200);
    const evilJson = await evilRes.json() as Record<string, unknown>;
    expect(evilJson["mode"]).toBe("fork");
    expect("argv" in evilJson).toBe(false);
    expect(JSON.stringify(evilJson)).not.toContain("evil.example");
    expect(capturedArgv).toEqual(["codex", "fork", "--no-daemon", "s-evil"]);
  });

  it("refuses hc-only proxy hosts with 400 unsupported without calling hub or launcher", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-hc-refuse-"));
    const { link, calls } = fakeLink({
      "t-active": { thread: "t-active", harness: "claude", session_id: "claude-a1", cwd: "/tmp/proj", status: "running" },
    });
    const hub = createThreadHub(link);
    let launchCount = 0;

    const hcProxyApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "hc-proxy-state"),
      token: "hc-proxy-token",
      machines: false,
      bridgeOnly: true,
      localFiles: false,
      fapDisabled: true,
      experimentalFapHandoff: true,
      sidecar: false,
      fapHub: hub,
      fapHandoffLauncher: async () => {
        launchCount += 1;
        return { workspaceId: "ws-hc", tabId: "tab-hc", paneId: "pane-hc" };
      },
    });

    try {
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
        body: JSON.stringify({ threadId: "t-active", paneId: "pane-1" }),
      });
      expect(releaseRes.status).toBe(400);
      expect(await releaseRes.json()).toMatchObject({ error: { code: "unsupported" } });

      expect(calls).toEqual([]);
      expect(launchCount).toBe(0);
    } finally {
      await hcProxyApp.stop();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces owner-only panes across repeated query params, text/plain JSON bodies, files/dirs/diffs/history/seen, and recomputes mixed-tab sidebar status (Item 2, Small #5)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-a2-1-"));
    const visibleDir = join(tmp, "visible-proj");
    const secretDir = join(tmp, "secret-proj");
    const secretWsDir = join(tmp, "secret-ws-proj");
    mkdirSync(visibleDir, { recursive: true });
    mkdirSync(secretDir, { recursive: true });
    mkdirSync(secretWsDir, { recursive: true });
    writeFileSync(join(visibleDir, "public.txt"), "public content", "utf8");
    writeFileSync(join(secretDir, "secret.txt"), "top secret content", "utf8");

    const snapshotFixture = {
      version: "0.1.23",
      protocol: 22,
      workspaces: [
        // Mixed workspace containing 1 visible idle pane + 1 hidden blocked owner-only pane in the SAME tab!
        { workspace_id: "ws-1", label: "Work", number: 1, active_tab_id: "tab-mixed", agent_status: "blocked", focused: false, pane_count: 2, tab_count: 1 },
        // Owner-only workspace
        { workspace_id: "ws-secret", label: "SecretWS", number: 2, active_tab_id: "tab-secret", agent_status: "working", focused: false, pane_count: 1, tab_count: 1 },
      ],
      tabs: [
        { tab_id: "tab-mixed", workspace_id: "ws-1", label: "Mixed", number: 1, agent_status: "blocked", focused: false, pane_count: 2 },
        { tab_id: "tab-secret", workspace_id: "ws-secret", label: "SecretTab", number: 1, agent_status: "working", focused: false, pane_count: 1 },
      ],
      panes: [
        {
          pane_id: "pane-ordinary",
          terminal_id: "pane-ordinary",
          workspace_id: "ws-1",
          tab_id: "tab-mixed",
          agent: "claude",
          agent_status: "idle",
          cwd: visibleDir,
          foreground_cwd: visibleDir,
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
          tab_id: "tab-mixed",
          agent: "claude",
          agent_status: "blocked",
          cwd: secretDir,
          foreground_cwd: secretDir,
          title: "secret-fap",
          terminal_title: "secret-fap",
          label: null,
          focused: false,
          revision: 1,
          fap_owner_only: true as const,
          fap_thread: "thr-secret",
          fap_handoff_mode: "co-attach",
        },
        {
          pane_id: "pane-ws-secret",
          terminal_id: "pane-ws-secret",
          workspace_id: "ws-secret",
          tab_id: "tab-secret",
          agent: "claude",
          agent_status: "working",
          cwd: secretWsDir,
          foreground_cwd: secretWsDir,
          title: "secret-ws-pane",
          terminal_title: "secret-ws-pane",
          label: null,
          focused: false,
          revision: 1,
          fap_owner_only: true as const,
          fap_thread: "thr-secret-2",
          fap_handoff_mode: "takeover",
        },
      ],
      layouts: [
        {
          workspace_id: "ws-1",
          tab_id: "tab-mixed",
          area: { x: 0, y: 0, width: 100, height: 100 },
          focused_pane_id: "pane-handoff",
          panes: [
            { pane_id: "pane-ordinary", focused: false, rect: { x: 0, y: 0, width: 50, height: 100 } },
            { pane_id: "pane-handoff", focused: true, rect: { x: 50, y: 0, width: 50, height: 100 } },
          ],
          splits: [],
          zoomed: false,
        },
        {
          workspace_id: "ws-secret",
          tab_id: "tab-secret",
          area: { x: 0, y: 0, width: 100, height: 100 },
          focused_pane_id: "pane-ws-secret",
          panes: [{ pane_id: "pane-ws-secret", focused: true, rect: { x: 0, y: 0, width: 100, height: 100 } }],
          splits: [],
          zoomed: false,
        },
      ],
      agents: [
        { pane_id: "pane-ordinary", terminal_id: "pane-ordinary", workspace_id: "ws-1", tab_id: "tab-mixed", agent: "claude", agent_status: "idle", focused: false, revision: 1 },
        { pane_id: "pane-handoff", terminal_id: "pane-handoff", workspace_id: "ws-1", tab_id: "tab-mixed", agent: "claude", agent_status: "blocked", focused: false, revision: 1 },
        { pane_id: "pane-ws-secret", terminal_id: "pane-ws-secret", workspace_id: "ws-secret", tab_id: "tab-secret", agent: "claude", agent_status: "working", focused: false, revision: 1 },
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

    const aclApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "portal-state"),
      token: "owner-secret",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      experimentalFapHandoff: true,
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
      // Seed seen records for ordinary pane, owner-only pane, and FAP thread.
      await aclApp.context.services.seen.record({ pc: "local", epoch: "e1", pane: "pane-ordinary", id: 1 });
      await aclApp.context.services.seen.record({ pc: "local", epoch: "e1", pane: "pane-handoff", id: 1 });
      await aclApp.context.services.seen.record({ pc: "local", epoch: FAP_SEEN_EPOCH, pane: fapTarget("thr-secret"), id: 1 });

      // 1. Small #5: Mixed tab (1 visible idle + 1 hidden blocked) reports "idle" in visitor snapshot tab & workspace sidebar status!
      const portalSession = await fetch(`${portalOrigin}/api/session`, { headers: portalHeaders });
      expect(portalSession.status).toBe(200);
      const portalSnap = (await portalSession.json() as {
        snapshot: {
          panes: Array<{ pane_id: string }>;
          tabs: Array<{ tab_id: string; pane_count: number; agent_status: string }>;
          workspaces: Array<{ workspace_id: string; pane_count: number; agent_status: string }>;
        };
      }).snapshot;
      expect(portalSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary"]);
      expect(portalSnap.tabs).toEqual([expect.objectContaining({ tab_id: "tab-mixed", pane_count: 1, agent_status: "idle" })]);
      expect(portalSnap.workspaces).toEqual([expect.objectContaining({ workspace_id: "ws-1", pane_count: 1, agent_status: "idle" })]);

      // Owner sees all panes and blocked status.
      const ownerSession = await fetch(`${portalOrigin}/api/session`, { headers: ownerHeaders });
      const ownerSnap = (await ownerSession.json() as { snapshot: { panes: Array<{ pane_id: string }>; tabs: Array<{ tab_id: string; agent_status: string }> } }).snapshot;
      expect(ownerSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary", "pane-handoff", "pane-ws-secret"]);
      expect(ownerSnap.tabs[0]?.agent_status).toBe("blocked");

      // 2. Repeated ?pane_id=visible&pane_id=hidden on /api/pane/summary -> 403 owner_only!
      const repeatedSummary = await fetch(`${portalOrigin}/api/pane/summary?pane_id=pane-ordinary&pane_id=pane-handoff`, { headers: portalHeaders });
      expect(repeatedSummary.status).toBe(403);
      expect(await repeatedSummary.json()).toMatchObject({ error: { code: "owner_only" } });

      // 3. POST /api/pane/input with Content-Type: text/plain AND omitted Content-Type carrying JSON -> 403 owner_only!
      const textPlainInput = await fetch(`${portalOrigin}/api/pane/input`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "text/plain" },
        body: JSON.stringify({ pane_id: "pane-handoff", text: "sneak" }),
      });
      expect(textPlainInput.status).toBe(403);
      expect(await textPlainInput.json()).toMatchObject({ error: { code: "owner_only" } });

      const noCtBytes = new TextEncoder().encode(JSON.stringify({ pane_id: "pane-handoff", text: "sneak" }));
      const noCtReq = new Request(`${portalOrigin}/api/pane/input`, {
        method: "POST",
        headers: portalHeaders,
        body: noCtBytes,
      });
      // Small #7: Uint8Array body ensures Request does NOT synthesize Content-Type: text/plain;charset=UTF-8.
      expect(noCtReq.headers.get("content-type")).toBeNull();
      const noCtInput = await fetch(noCtReq);
      expect(noCtInput.status).toBe(403);
      expect(await noCtInput.json()).toMatchObject({ error: { code: "owner_only" } });

      // 4. File read, stat, directory list, workspace diff, and session-history targeting hidden pane or its folder -> ALL 403 owner_only!
      const blockedCrossRouteRequests: Array<Promise<Response>> = [
        fetch(`${portalOrigin}/api/fs/file?pane_id=pane-handoff&path=secret.txt`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/fs/file?path=${encodeURIComponent(join(secretDir, "secret.txt"))}`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/fs/stat?path=${encodeURIComponent(join(secretDir, "secret.txt"))}`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/workspace/directories?pane_id=pane-handoff`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/workspace/directories?path=${encodeURIComponent(secretDir)}`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/workspace/diff/files?pane_id=pane-handoff`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/workspace/diff/files?directory=${encodeURIComponent(secretDir)}`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/sessions/history?workspace_id=ws-secret&agent=claude`, { headers: portalHeaders }),
        fetch(`${portalOrigin}/api/sessions/history?workspace_id=ws-1&agent=claude&pane_id=pane-handoff`, { headers: portalHeaders }),
      ];
      for (const req of blockedCrossRouteRequests) {
        const res = await req;
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ error: { code: "owner_only" } });
      }

      // Visible folder file read still works for portal drive visitor.
      const visibleFile = await fetch(`${portalOrigin}/api/fs/file?path=${encodeURIComponent(join(visibleDir, "public.txt"))}`, { headers: portalHeaders });
      expect(visibleFile.status).toBe(200);

      // 5. Seen records: GET omits hidden pane & fap: target; POST targeting hidden pane -> 403 owner_only!
      const portalSeenGet = await fetch(`${portalOrigin}/api/seen`, { headers: portalHeaders });
      expect(portalSeenGet.status).toBe(200);
      const seenList = (await portalSeenGet.json() as { finishes: Array<{ pane: string }> }).finishes;
      expect(seenList.map((f) => f.pane)).toEqual(["pane-ordinary"]);

      const portalSeenPost = await fetch(`${portalOrigin}/api/seen`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ pc: "local", epoch: "e1", pane: "pane-handoff", id: 2 }),
      });
      expect(portalSeenPost.status).toBe(403);
      expect(await portalSeenPost.json()).toMatchObject({ error: { code: "owner_only" } });

      const portalSeenFapPost = await fetch(`${portalOrigin}/api/seen`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ pc: "local", epoch: FAP_SEEN_EPOCH, pane: fapTarget("thr-secret"), id: 2 }),
      });
      expect(portalSeenFapPost.status).toBe(403);
      expect(await portalSeenFapPost.json()).toMatchObject({ error: { code: "owner_only" } });

      // 6. /ws hides pane-handoff and refuses attach/input/submit targeting pane-handoff with owner_only.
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
      const wsSnap = snapshotFrame["snapshot"] as { panes: Array<{ pane_id: string }>; tabs: Array<{ agent_status: string }> };
      expect(wsSnap.panes.map((p) => p.pane_id)).toEqual(["pane-ordinary"]);
      expect(wsSnap.tabs[0]?.agent_status).toBe("idle");

      ws.send(JSON.stringify({ type: "attach", pane_id: "pane-handoff", cols: 80, rows: 24 }));
      expect(await nextMatching((f) => f["type"] === "error")).toMatchObject({ type: "error", code: "owner_only", pane_id: "pane-handoff" });

      ws.send(JSON.stringify({ type: "input", id: 7, pane_id: "pane-handoff", text: "rm -rf" }));
      expect(await nextMatching((f) => f["type"] === "error")).toMatchObject({ type: "error", code: "owner_only", pane_id: "pane-handoff" });
      expect(await nextMatching((f) => f["type"] === "input-result")).toMatchObject({ type: "input-result", id: 7, pane_id: "pane-handoff", ok: false, code: "owner_only" });
      ws.close();
    } finally {
      await aclApp.stop();
      subSpy.mockRestore();
      readSpy.mockRestore();
      snapSpy.mockRestore();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("serializes takeovers, binds post-launch failures, returns 500 on release persistence failure, and fails closed on corrupt lock store (Items 3 & 4, Small #2)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-atomic-"));
    const canonicalId = "00000000-0000-7000-8000-00000000cc01";
    const lockDir = join(tmp, "locks");
    mkdirSync(lockDir, { recursive: true });
    const lockStatePath = join(lockDir, FAP_HANDOFF_LOCKS_FILE);

    let releaseInterrupt: () => void = () => {};
    let markInterruptStarted: () => void = () => {};
    const interruptStarted = new Promise<void>((resolve) => { markInterruptStarted = resolve; });
    const interruptGate = new Promise<void>((resolve) => { releaseInterrupt = resolve; });
    let status = "running";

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
                status,
              },
            } as Result;
          }
          if (op === "thread_interrupt") {
            markInterruptStarted();
            await interruptGate;
            status = "interrupted";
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
      const hub1 = createThreadHub(makeLink(), { lockStatePath, herdrIdentity: () => "core-1" });
      const origin = "http://127.0.0.1:7317";
      const owner: Access = { level: "full", via: "token", role: "drive" };

      // Before baseline completes, handoff returns 503 baseline_not_ready.
      const beforeBaseline = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: canonicalId, mode: "takeover" }),
        }),
        owner,
        { hub: hub1, featureEnabled: true, launchTerminal: async () => ({ workspaceId: "w", tabId: "t", paneId: "p" }) },
      );
      expect(beforeBaseline.status).toBe(503);
      expect(await beforeBaseline.json()).toMatchObject({ error: { code: "baseline_not_ready" } });

      hub1.reconcileLivePanes([], new Set(), "core-1");

      let launches = 0;
      const launchTerminal = async (req: HandoffLaunchRequest) => {
        launches += 1;
        expect(req.plan.labels["ovis.fap_thread"]).toBe(canonicalId);
        expect(req.plan.labels["ovis.fap_owner_only"]).toBe("1");
        return { workspaceId: "ws-1", tabId: "tab-1", paneId: `pane-${launches}` };
      };

      // 1. Start takeover #1 via alias -> pauses in thread_interrupt after atomic reservation.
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
      expect(coAttach.status).toBe(409);
      expect(webWrite).toMatchObject({ kind: "error", error: { code: "writes_held" } });

      releaseInterrupt();
      expect((await takeover1).status).toBe(200);
      expect(launches).toBe(1);
      expect(hub1.lockedPaneOf(canonicalId)).toBe("pane-1");

      // 2. Small #2: persistence failure on release returns 500 persist_failed and keeps the lock active!
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        chmodSync(lockDir, 0o500);
        try {
          const failRel = await handleFapReleaseHandoff(
            new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
              method: "POST",
              headers: { origin, "content-type": "application/json" },
              body: JSON.stringify({ thread: canonicalId, paneId: "pane-1" }),
            }),
            owner,
            hub1,
            { featureEnabled: true, checkPaneLive: async () => false },
          );
          expect(failRel.status).toBe(500);
          expect(await failRel.json()).toMatchObject({ error: { code: "persist_failed" } });
          expect(hub1.lockedPaneOf(canonicalId)).toBe("pane-1");
        } finally {
          chmodSync(lockDir, 0o700);
        }
      }

      // Release succeeds once writable again (with live hc confirming pane detached).
      const okRel = await handleFapReleaseHandoff(
        new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "friendly-alias", paneId: "pane-1" }),
        }),
        owner,
        hub1,
        { featureEnabled: true, checkPaneLive: async () => false },
      );
      expect(okRel.status).toBe(200);
      expect(await okRel.json()).toEqual({ ok: true, released: true });

      // 3. Confirmed post-launch failure binds lock to already-launched pane (never rolls back!).
      const postLaunchRes = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: canonicalId, mode: "takeover" }),
        }),
        owner,
        {
          hub: hub1,
          featureEnabled: true,
          launchTerminal: async () => {
            throw Object.assign(new herdrClient.HerdrError("internal", "snapshot failed"), { launchedPaneId: "pane-stray" });
          },
        },
      );
      expect(postLaunchRes.status).toBeGreaterThanOrEqual(400);
      expect(hub1.lockedPaneOf(canonicalId)).toBe("pane-stray");
      await hub1.close();

      // 4. Corrupt lock file with feature ON refuses /ws/fap writes with error 102 and HTTP routes with 503 lock_store_corrupt!
      const corruptStateDir = join(tmp, "corrupt-state");
      mkdirSync(corruptStateDir, { recursive: true });
      const corruptPath = join(corruptStateDir, FAP_HANDOFF_LOCKS_FILE);
      const corruptText = "NOT-JSON-LOCK-STORE";
      writeFileSync(corruptPath, corruptText, "utf8");
      const corruptHub = createThreadHub(makeLink(), { lockStatePath: corruptPath, herdrIdentity: () => "core-1" });
      const corruptApp = createServer({
        port: 0,
        hostname: "127.0.0.1",
        stateDir: corruptStateDir,
        token: "owner-token",
        tailscaleOwner: null,
        machines: false,
        sidecar: false,
        experimentalFapHandoff: true,
        fapHub: corruptHub,
      });
      const corruptOrigin = `http://127.0.0.1:${corruptApp.port}`;
      try {
        const ws = await connect("/ws/fap", "owner", {}, corruptApp.port);
        expect(ws).not.toBeNull();
        expect(await ask(ws!, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
          .toMatchObject({ id: 1, result: { access: "operate" } });
        expect(await ask(ws!, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_send", params: { thread: canonicalId, prompt: "fail-closed" } } }))
          .toMatchObject({ id: 2, error: { code: 102 } });
        ws!.close();

        const hRes = await fetch(`${corruptOrigin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin: corruptOrigin, "content-type": "application/json", authorization: "Bearer owner-token" },
          body: JSON.stringify({ thread: canonicalId, mode: "takeover" }),
        });
        expect(hRes.status).toBe(503);
        expect(await hRes.json()).toMatchObject({ error: { code: "lock_store_corrupt" } });

        const rRes = await fetch(`${corruptOrigin}${FAP_RELEASE_HANDOFF_PATH}`, {
          method: "POST",
          headers: { origin: corruptOrigin, "content-type": "application/json", authorization: "Bearer owner-token" },
          body: JSON.stringify({ threadId: canonicalId, paneId: "pane-1" }),
        });
        expect(rRes.status).toBe(503);
        expect(await rRes.json()).toMatchObject({ error: { code: "lock_store_corrupt" } });
        expect(readFileSync(corruptPath, "utf8")).toBe(corruptText);
      } finally {
        await corruptApp.stop();
        await corruptHub.close();
      }
    } finally {
      chmodSync(lockDir, 0o700);
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces always-on privacy with feature OFF, peer-bridge withholding, resolved resource auth (swap/group-close/symlink/history), parent_pane_id stripping, and route body limits (Items 1, 2, 3, Small #4 & #5)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-fap-r3-acl-"));
    const visibleDir = join(tmp, "visible");
    const secretDir = join(tmp, "secret");
    mkdirSync(visibleDir, { recursive: true });
    mkdirSync(secretDir, { recursive: true });
    writeFileSync(join(visibleDir, "ok.txt"), "ok", "utf8");
    const secretFile = join(secretDir, "creds.txt");
    writeFileSync(secretFile, "secret", "utf8");
    const symlinkInVisible = join(visibleDir, "link-to-secret.txt");
    symlinkSync(secretFile, symlinkInVisible);

    const fixtureSnapshot = {
      version: "0.1.23",
      protocol: 22,
      workspaces: [
        {
          workspace_id: "ws-main",
          label: "Main",
          number: 1,
          active_tab_id: "tab-main",
          agent_status: "blocked",
          focused: false,
          pane_count: 3,
          tab_count: 1,
          worktree: { repo_key: "repo-1", is_linked_worktree: false, checkout_path: secretDir, branch: "main", label: "main" },
        },
        {
          workspace_id: "ws-wt-secret",
          label: "Worktree",
          number: 2,
          active_tab_id: "tab-wt",
          agent_status: "working",
          focused: false,
          pane_count: 1,
          tab_count: 1,
          worktree: { repo_key: "repo-1", is_linked_worktree: true, checkout_path: secretDir, branch: "feat", label: "feat" },
        },
      ],
      tabs: [
        { tab_id: "tab-main", workspace_id: "ws-main", label: "MainTab", number: 1, agent_status: "blocked", focused: false, pane_count: 3 },
        { tab_id: "tab-wt", workspace_id: "ws-wt-secret", label: "WtTab", number: 1, agent_status: "working", focused: false, pane_count: 1 },
      ],
      panes: [
        {
          pane_id: "pane-v1",
          terminal_id: "pane-v1",
          workspace_id: "ws-main",
          tab_id: "tab-main",
          agent: "claude",
          agent_status: "idle",
          cwd: visibleDir,
          foreground_cwd: visibleDir,
          title: "v1",
          terminal_title: "v1",
          label: null,
          focused: false,
          revision: 1,
          parent_pane_id: "pane-secret",
        },
        {
          pane_id: "pane-v2",
          terminal_id: "pane-v2",
          workspace_id: "ws-main",
          tab_id: "tab-main",
          agent: "claude",
          agent_status: "idle",
          cwd: visibleDir,
          foreground_cwd: visibleDir,
          title: "v2",
          terminal_title: "v2",
          label: null,
          focused: false,
          revision: 1,
        },
        {
          pane_id: "pane-secret",
          terminal_id: "pane-secret",
          workspace_id: "ws-main",
          tab_id: "tab-main",
          agent: "claude",
          agent_status: "blocked",
          cwd: secretDir,
          foreground_cwd: secretDir,
          title: "secret",
          terminal_title: "secret",
          label: null,
          focused: true,
          revision: 1,
          fap_owner_only: true as const,
          fap_thread: "thr-surviving",
          fap_handoff_mode: "takeover",
        },
        {
          pane_id: "pane-wt-secret",
          terminal_id: "pane-wt-secret",
          workspace_id: "ws-wt-secret",
          tab_id: "tab-wt",
          agent: "claude",
          agent_status: "working",
          cwd: secretDir,
          foreground_cwd: secretDir,
          title: "wt-secret",
          terminal_title: "wt-secret",
          label: null,
          focused: false,
          revision: 1,
          fap_owner_only: true as const,
          fap_thread: "thr-wt",
          fap_handoff_mode: "takeover",
        },
      ],
      layouts: [
        {
          workspace_id: "ws-main",
          tab_id: "tab-main",
          area: { x: 0, y: 0, width: 150, height: 100 },
          focused_pane_id: "pane-secret",
          panes: [
            { pane_id: "pane-v1", focused: false, rect: { x: 0, y: 0, width: 50, height: 100 } },
            { pane_id: "pane-v2", focused: false, rect: { x: 50, y: 0, width: 50, height: 100 } },
            { pane_id: "pane-secret", focused: true, rect: { x: 100, y: 0, width: 50, height: 100 } },
          ],
          splits: [],
          zoomed: false,
        },
        {
          workspace_id: "ws-wt-secret",
          tab_id: "tab-wt",
          area: { x: 0, y: 0, width: 100, height: 100 },
          focused_pane_id: "pane-wt-secret",
          panes: [{ pane_id: "pane-wt-secret", focused: true, rect: { x: 0, y: 0, width: 100, height: 100 } }],
          splits: [],
          zoomed: false,
        },
      ],
      agents: [],
      focused_workspace_id: "ws-main",
      focused_tab_id: "tab-main",
      focused_pane_id: "pane-secret",
    };

    let failSnapshot = false;
    const snapSpy = spyOn(herdrClient, "sessionSnapshot").mockImplementation(async () => {
      if (failSnapshot) throw new Error("herdr unreachable");
      return fixtureSnapshot as never;
    });
    const paneGetSpy = spyOn(herdrClient, "paneGet").mockImplementation(async (id: string) => {
      if (failSnapshot) throw new Error("herdr unreachable");
      const found = fixtureSnapshot.panes.find((p) => p.pane_id === id);
      if (!found) throw new Error(`pane not found: ${id}`);
      return found as never;
    });
    const readSpy = spyOn(herdrClient, "paneRead").mockResolvedValue({ format: "text", lines: ["ok"], source: "recent", total_lines: 1 } as never);
    const swapDirSpy = spyOn(herdrClient, "paneSwap").mockResolvedValue({ changed: true, reason: null, target_pane_id: "pane-secret" } as never);
    const swapWithSpy = spyOn(herdrClient, "paneSwapWith").mockResolvedValue({ changed: true, reason: null, target_pane_id: "pane-v2" } as never);
    const wsCloseSpy = spyOn(herdrClient, "workspaceClose").mockResolvedValue(undefined as never);
    const subSpy = spyOn(herdrClient, "subscribeEvents").mockImplementation((_subs, handlers) => {
      queueMicrotask(() => handlers.onStarted?.());
      return { close() {} };
    });

    // Notice experimentalFapHandoff is OFF (default)!
    const srv = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: join(tmp, "state"),
      token: "owner-token",
      bridgeToken: "bridge-peer-secret",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      herdrIdentity: () => "herdr-r3",
      portal: {
        authorize: () => {},
        resume: async () => {},
        shutdown: async () => {},
        vouches: (proof: string | null) => proof === "portal-ok",
        serves: () => true,
        roleFor: () => "drive",
      } as never,
    });
    const origin = `http://127.0.0.1:${srv.port}`;
    const portalHeaders = {
      origin,
      "x-portal-proof": "portal-ok",
      "x-portal-user": "guest",
      "x-portal-auth": "credential",
    };
    const bridgeHeaders = {
      origin,
      authorization: "Bearer bridge-peer-secret",
    };
    const peerHeaderHeaders = {
      origin,
      authorization: "Bearer owner-token",
      "x-ovis-peer-bridge": "1",
    };

    try {
      // Item 1: Feature is OFF -> zero fapHub, yet surviving fap_owner_only panes are STILL hidden & refused!
      expect(srv.context.services.core.fapHub).toBeUndefined();

      const portalSess = await fetch(`${origin}/api/session`, { headers: portalHeaders });
      expect(portalSess.status).toBe(200);
      const portalSnap = (await portalSess.json() as { snapshot: { panes: Array<{ pane_id: string; parent_pane_id?: string }> } }).snapshot;
      expect(portalSnap.panes.map((p) => p.pane_id)).toEqual(["pane-v1", "pane-v2"]);
      // Small #4: hidden parent_pane_id stripped!
      expect("parent_pane_id" in portalSnap.panes[0]!).toBe(false);

      // Item 1: Surviving private pane reads & input are refused 403 even with feature OFF!
      expect((await fetch(`${origin}/api/pane/read?pane_id=pane-secret`, { headers: portalHeaders })).status).toBe(403);
      expect((await fetch(`${origin}/api/pane/input`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ pane_id: "pane-secret", text: "hi" }),
      })).status).toBe(403);

      // Item 3: Peer bridges (bridgeAuthorized like old 0.5.16 PC A, AND x-ovis-peer-bridge: 1) withhold private panes too!
      for (const peerHdrs of [bridgeHeaders, peerHeaderHeaders]) {
        const peerSess = await fetch(`${origin}/api/session`, { headers: peerHdrs });
        expect(peerSess.status).toBe(200);
        const peerSnap = (await peerSess.json() as { snapshot: { panes: Array<{ pane_id: string }> } }).snapshot;
        expect(peerSnap.panes.map((p) => p.pane_id)).toEqual(["pane-v1", "pane-v2"]);
        expect((await fetch(`${origin}/api/pane/read?pane_id=pane-secret`, { headers: peerHdrs })).status).toBe(403);
      }

      // Item 2 (directional swap): pane-v2 swapping RIGHT hits hidden pane-secret -> 403 owner_only (0 paneSwap calls!).
      const swapHidden = await fetch(`${origin}/api/pane/swap`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ pane_id: "pane-v2", direction: "right" }),
      });
      expect(swapHidden.status).toBe(403);
      expect(swapDirSpy).not.toHaveBeenCalled();

      // Directional swap LEFT from pane-v2 hits visible pane-v1 -> executes paneSwapWith("pane-v2", "pane-v1")!
      const swapVisible = await fetch(`${origin}/api/pane/swap`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ pane_id: "pane-v2", direction: "left" }),
      });
      expect(swapVisible.status).toBe(200);
      expect(swapWithSpy).toHaveBeenCalledWith("pane-v2", "pane-v1");
      expect(swapDirSpy).not.toHaveBeenCalled();

      // Item 2 (group close): closing ws-main with close_group: true expands to ws-wt-secret (which holds pane-wt-secret) -> 403!
      const groupClose = await fetch(`${origin}/api/workspace/close`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ workspace_id: "ws-main", close_group: true }),
      });
      expect(groupClose.status).toBe(403);
      expect(wsCloseSpy).not.toHaveBeenCalled();

      // Item 2 (symlink file resolution): symlink in visibleDir pointing into secretDir resolves realpath -> 403!
      const symlinkFile = await fetch(`${origin}/api/fs/file?pane_id=pane-v1&path=link-to-secret.txt`, { headers: portalHeaders });
      expect(symlinkFile.status).toBe(403);

      // Item 2 (session history retained checkout): ws-main has visible pane-v1, but its worktree.checkout_path is secretDir -> 403!
      const historyRes = await fetch(`${origin}/api/sessions/history?workspace_id=ws-main&agent=claude`, { headers: portalHeaders });
      expect(historyRes.status).toBe(403);

      // Small #5: Route body size limit runs BEFORE auth on /api/seen (> 8 KB returns 413 too_large!).
      const hugeSeen = await fetch(`${origin}/api/seen`, {
        method: "POST",
        headers: { ...portalHeaders, "content-type": "application/json" },
        body: JSON.stringify({ pc: "local", epoch: "e1", pane: "pane-secret", id: 1, answer: "x".repeat(10_000) }),
      });
      expect(hugeSeen.status).toBe(413);

      // Item 1 (fail-closed on snapshot failure): when snapshot lookup fails, unknown pane is refused 403 owner_only!
      failSnapshot = true;
      const failClosedRead = await fetch(`${origin}/api/pane/read?pane_id=pane-never-seen`, { headers: portalHeaders });
      expect(failClosedRead.status).toBe(403);
      expect(await failClosedRead.json()).toMatchObject({ error: { code: "owner_only" } });
    } finally {
      await srv.stop();
      subSpy.mockRestore();
      wsCloseSpy.mockRestore();
      swapWithSpy.mockRestore();
      swapDirSpy.mockRestore();
      readSpy.mockRestore();
      paneGetSpy.mockRestore();
      snapSpy.mockRestore();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces strict stopped-status allowlist, release detach proof, bind failure handling, no mutable fallback, and genuine overlapping co-attach-first (Items 5, 6, 7, Small #6)", async () => {
    const origin = "http://127.0.0.1:7317";
    const owner: Access = { level: "full", via: "token", role: "drive" };

    // 1. Item 6: Missing or unrecognized thread status counts as NOT stopped (interrupts and aborts if status stays unknown).
    for (const statusValue of [undefined, "", "pausing-unknown"]) {
      let launches = 0;
      let interrupted = 0;
      const unknownStatusLink: Link = {
        async hello() { return { link: 1, ops: ["thread_read", "thread_interrupt"], access: "operate", preset_ceiling: "auto" }; },
        async call(op): Promise<Result> {
          if (op === "thread_read") {
            return {
              kind: "ok",
              thread: {
                thread: "t-unknown-status",
                harness: "claude",
                session_id: "sess-u",
                cwd: "/tmp",
                ...(statusValue === undefined ? {} : { status: statusValue }),
              },
            };
          }
          if (op === "thread_interrupt") {
            interrupted += 1;
            return { kind: "ok" };
          }
          return { kind: "ok" };
        },
        subscribe({ signal }): AsyncIterable<Delivered> {
          return {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  await new Promise<void>((resolve) => {
                    if (signal?.aborted) resolve();
                    else signal?.addEventListener("abort", () => resolve(), { once: true });
                  });
                  return { done: true, value: undefined };
                },
                async return() { return { done: true, value: undefined }; },
              };
            },
          };
        },
        async close() {},
      };
      const unknownHub = createThreadHub(unknownStatusLink);
      const res = await handleFapHandoffTerminal(
        new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ thread: "t-unknown-status", mode: "takeover" }),
        }),
        owner,
        {
          hub: unknownHub,
          featureEnabled: true,
          interruptStopTimeoutMs: 40,
          launchTerminal: async () => { launches += 1; return { workspaceId: "w", tabId: "t", paneId: "p" }; },
        },
      );
      expect(res.status).toBe(504);
      expect(await res.json()).toMatchObject({ error: { code: "interrupt_not_stopped" } });
      expect(interrupted).toBe(1);
      expect(launches).toBe(0);
      expect(unknownHub.isWriteLocked("t-unknown-status")).toBe(false);
      await unknownHub.close();
    }

    // 2. Item 7: thread_read without authoritative canonical id refuses 502 invalid_response (never falls back to selector) & forwards caller scope.
    const seenReadParams: Array<Record<string, unknown>> = [];
    const noIdLink: Link = {
      async hello() { return { link: 1, ops: ["thread_read"], access: "operate", preset_ceiling: "auto" }; },
      async call(op, params): Promise<Result> {
        if (op === "thread_read") {
          seenReadParams.push(params as Record<string, unknown>);
          return { kind: "ok", harness: "claude", session_id: "s1", cwd: "/tmp", status: "idle" };
        }
        return { kind: "ok" };
      },
      subscribe(): AsyncIterable<Delivered> { return { async *[Symbol.asyncIterator]() {} }; },
      async close() {},
    };
    const noIdHub = createThreadHub(noIdLink);
    const noIdRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "mutable-alias", cwd: "/proj", harness: "claude", all_scope: true, mode: "takeover" }),
      }),
      owner,
      { hub: noIdHub, featureEnabled: true, launchTerminal: async () => ({ workspaceId: "w", tabId: "t", paneId: "p" }) },
    );
    expect(noIdRes.status).toBe(502);
    expect(await noIdRes.json()).toMatchObject({ error: { code: "invalid_response" } });
    expect(seenReadParams[0]).toEqual({ thread: "mutable-alias", cwd: "/proj", harness: "claude", all_scope: true });
    await noIdHub.close();

    // 3. Item 5: bindHandoffPane returning false reports explicit 500 handoff_bind_failed and keeps pane protected fail-closed!
    const { link: bindFailLink } = fakeLink({
      "t-bind-fail": { thread: "t-bind-fail", harness: "claude", session_id: "s-bf", cwd: "/tmp", status: "idle" },
    });
    const bindFailHub = createThreadHub(bindFailLink);
    const wrappedFailHub = {
      ...bindFailHub,
      bindHandoffPane: () => false,
    };
    const markedPrivate: string[] = [];
    const bindFailRes = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-bind-fail", mode: "takeover" }),
      }),
      owner,
      {
        hub: wrappedFailHub,
        featureEnabled: true,
        onPaneLaunched: (id) => markedPrivate.push(id),
        launchTerminal: async () => ({ workspaceId: "w", tabId: "t", paneId: "pane-bf" }),
      },
    );
    expect(bindFailRes.status).toBe(500);
    expect(await bindFailRes.json()).toMatchObject({ error: { code: "handoff_bind_failed", paneId: "pane-bf" } });
    expect(markedPrivate).toEqual(["pane-bf"]);
    // Reservation was NOT cancelled after launch -> writes remain locked fail-closed!
    expect(bindFailHub.isWriteLocked("t-bind-fail")).toBe(true);
    await bindFailHub.close();

    // 4. Small #6 (genuine overlapping co-attach-first) + Item 6 (release requires live hc detach proof).
    const { link: coLink } = fakeLink({
      "t-co": {
        thread: "t-co",
        harness: "codex",
        surface: "app-server",
        socket_url: "unix:///tmp/codex.sock",
        session_id: "s-co",
        cwd: "/tmp",
        status: "idle",
      },
    });
    const coHub = createThreadHub(coLink);
    const launchEntered = Promise.withResolvers<void>();
    const releaseCoLaunch = Promise.withResolvers<void>();
    let coLaunches = 0;

    // Start co-attach first and pause inside launcher so reservation overlaps concurrent takeover!
    const coPromise = handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-co", mode: "co-attach" }),
      }),
      owner,
      {
        hub: coHub,
        featureEnabled: true,
        launchTerminal: async () => {
          coLaunches += 1;
          launchEntered.resolve();
          await releaseCoLaunch.promise;
          return { workspaceId: "w", tabId: "t", paneId: "pane-co-live" };
        },
      },
    );
    await launchEntered.promise;

    // Concurrent takeover while co-attach launch is IN FLIGHT -> 409 writes_held!
    const takeoverDuringCo = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-co", mode: "takeover" }),
      }),
      owner,
      { hub: coHub, featureEnabled: true, launchTerminal: async () => ({ workspaceId: "w", tabId: "t", paneId: "pane-bad" }) },
    );
    expect(takeoverDuringCo.status).toBe(409);
    expect(await takeoverDuringCo.json()).toMatchObject({ error: { code: "writes_held" } });

    releaseCoLaunch.resolve();
    expect((await coPromise).status).toBe(200);
    expect(coLaunches).toBe(1);

    // Concurrent takeover while co-attach pane is ACTIVE -> STILL 409 writes_held!
    const takeoverAfterCo = await handleFapHandoffTerminal(
      new Request(`${origin}${FAP_HANDOFF_TERMINAL_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-co", mode: "takeover" }),
      }),
      owner,
      { hub: coHub, featureEnabled: true, launchTerminal: async () => ({ workspaceId: "w", tabId: "t", paneId: "pane-bad" }) },
    );
    expect(takeoverAfterCo.status).toBe(409);

    // Item 6: Release refuses 409 pane_still_active when live hc reports pane still alive!
    let paneAlive = true;
    const stillAliveRes = await handleFapReleaseHandoff(
      new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-co", paneId: "pane-co-live" }),
      }),
      owner,
      coHub,
      { featureEnabled: true, checkPaneLive: async () => paneAlive },
    );
    expect(stillAliveRes.status).toBe(409);
    expect(await stillAliveRes.json()).toMatchObject({ error: { code: "pane_still_active" } });
    expect(coHub.handoffHoldOf("t-co")).toEqual({ paneId: "pane-co-live", mode: "co-attach" });

    // Item 6: Release fails closed 503 when live hc verification throws!
    const verifyFailRes = await handleFapReleaseHandoff(
      new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-co", paneId: "pane-co-live" }),
      }),
      owner,
      coHub,
      { featureEnabled: true, checkPaneLive: async () => { throw new Error("hc down"); } },
    );
    expect(verifyFailRes.status).toBe(503);
    expect(await verifyFailRes.json()).toMatchObject({ error: { code: "detach_verification_failed" } });
    expect(coHub.handoffHoldOf("t-co")).toEqual({ paneId: "pane-co-live", mode: "co-attach" });

    // Item 6: Release with closePane: true closes pane via hc, re-verifies absent, and unlocks!
    const closedPanes: string[] = [];
    const closeAndRelease = await handleFapReleaseHandoff(
      new Request(`${origin}${FAP_RELEASE_HANDOFF_PATH}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ thread: "t-co", paneId: "pane-co-live", closePane: true }),
      }),
      owner,
      coHub,
      {
        featureEnabled: true,
        checkPaneLive: async () => paneAlive,
        closePane: async (id) => { closedPanes.push(id); paneAlive = false; },
      },
    );
    expect(closeAndRelease.status).toBe(200);
    expect(await closeAndRelease.json()).toEqual({ ok: true, released: true });
    expect(closedPanes).toEqual(["pane-co-live"]);
    expect(coHub.handoffHoldOf("t-co")).toBeUndefined();
    await coHub.close();
  });
});
