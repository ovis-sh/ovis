import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { FAP_VIEWS_PATH } from "../../../packages/protocol/fap-views.ts";
import * as fap from "../services/fap/bridge.ts";
import * as runtime from "../herdr-core/runtime.ts";
import * as caps from "../runtime/capabilities.ts";
import { SharedBrowserTabs } from "../services/browser/shared-browser-tabs.ts";
import { ViewBroker } from "../services/fap/view-broker.ts";
import { workerViewRoute } from "./fap-views.ts";
import { MACHINE_OWNER_HEADER } from "../../../packages/protocol/machines.ts";

afterEach(() => mock.restore());

function fixture() {
  const thread = crypto.randomUUID();
  const hostId: string = crypto.randomUUID();
  const instanceId = crypto.randomUUID();
  const anchor = { bootId: "boot", hostId, thread };
  const state = { owner: true, readOnly: false, bridge: false, kind: "socket", here: true, drive: true, local: true,
    socket: "/own", live: true, instance: instanceId as string, controlId: "control-id", panelId: "bp_1234567",
    origin: true, sdk: false, paired: false, secure: false, reads: 0, acts: 0, off: false, lost: false, wrongThread: false, status: "running",
    hints: {} as Record<string, unknown>, machineOwner: false, hello: async () => ({ host_id: hostId }) };
  const view = () => ({ paneId: "p", panelId: state.panelId, controlId: state.controlId });
  const shared = new SharedBrowserTabs(() => {});
  const broker = new ViewBroker({ browser: view, tasks: () => [] });
  const ref = { provider: "herdr-core", terminal_id: "t1", instance_id: instanceId, ownership: "owned" };
  spyOn(fap, "hostBridge").mockReturnValue({
    hello: () => state.hello(),
    async callOnHost(host: string) {
      if (host !== hostId) return { kind: "error" };
      return { kind: "ok", thread: { thread: state.wrongThread ? "other" : thread, terminal_ref: ref, status: state.status, ...state.hints } };
    },
  } as never);
  spyOn(runtime, "heldCoreEndpoint").mockImplementation(() => state.socket || null);
  spyOn(runtime, "hcMachine").mockReturnValue(null);
  spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
  spyOn(runtime, "coreConnection").mockReturnValue({ async call() {
    return { address: "t1", state: state.live ? "live" : "ended", labels: { "fap.instance": state.instance, "fap.thread": thread } };
  } } as never);
  const browserControls = {
    forTerminal: view,
    state() { state.reads++; if (state.lost) state.drive = false; return { control: {}, frame: { data: "restricted" } }; },
    input() { state.acts++; },
    handBack() { state.acts++; },
  };
  const query = async (patch: object, signal?: AbortSignal) => {
    const request = new Request("http://localhost" + FAP_VIEWS_PATH, {
      method: "POST", ...(signal && { signal }), headers: { ...(state.origin && { origin: state.secure ? "https://device.test" : "http://localhost" }), ...(state.secure && { "x-forwarded-proto": "https" }), ...(state.sdk && { "x-ovis-client": "sdk" }), ...(state.machineOwner && { [MACHINE_OWNER_HEADER]: "1" }) }, body: JSON.stringify({ ...anchor, ...patch }),
    });
    const res = await workerViewRoute({
      request, pathname: FAP_VIEWS_PATH, loopback: state.here || state.secure, ownWindow: state.here, forwarded: state.secure,
      access: state.secure ? { level: "full", via: "tailscale" } : undefined, pairedDevice: state.paired ? {} : null, bridgeAuthorized: state.bridge,
      readOnly: state.readOnly, permissions: { owner: state.owner, terminalGrant: () => ({ deviceId: "own", readOnly: state.readOnly }) },
      ctx: { peer: { kind: state.kind }, services: {
        workerViews: state.off ? undefined : broker, browserPanels: { shared }, browserControls, bootId: "boot", options: { localFiles: state.local },
        devices: { canDrive: () => state.drive },
        core: { sessions: { captureLifetime: () => () => true }, passiveSnapshot: () => ({
          workspaces: [{ workspace_id: "w" }, { workspace_id: "other" }],
          panes: [{ terminal_id: "t1", pane_id: "p", workspace_id: "w", tab_id: "a", agent: "codex" }], herdr_lifetime: "lifetime",
        }) },
      } },
    } as never);
    if (!(res instanceof Response)) throw new Error("Missing worker view handler");
    return { status: res.status, body: await res.json() };
  };
  const proof = { instanceId, lifetime: "lifetime", panelId: state.panelId, controlId: state.controlId };
  return { state, query, proof, shared };
}

it("lets an owner machine proxy read a JPEG published by the destination FAP worker", async () => {
  const { state, query, shared } = fixture();
  const start = { scope: "browser-tab", action: "publish", workspaceId: "w", paneId: "p", terminalId: "t1", tabId: "a", lifetime: "lifetime", source: "harness" };
  try {
    const grant = (await query(start)).body as { id: string; publisher: string };
    const frame = "data:image/jpeg;base64,/9j/AA==";
    expect((await query({ scope: "browser-tab", action: "picture", ...grant, frame })).status).toBe(200);
    state.here = false;
    state.bridge = true;
    state.machineOwner = true;
    expect((await query({ scope: "browser-tab", action: "preview", id: grant.id })).body).toEqual({ frame });
  } finally { shared.stop(); }
});

it("accepts one locally published harness page and reserves viewing for direct owner windows", async () => {
  const { state, query, shared } = fixture();
  const scope = "browser-tab";
  const start = { scope, action: "publish", workspaceId: "w", paneId: "p", terminalId: "t1", tabId: "a", lifetime: "lifetime" };
  const frame = "data:image/jpeg;base64,/9j/AA==";
  try {
    state.here = false;
    expect((await query(start)).status).toBe(403);
    state.sdk = true;
    expect((await query(start)).status).toBe(403);
    state.here = true;
    for (const patch of [{ bootId: "prior" }, { terminalId: "wrong" }, { workspaceId: "other" }, { tabId: "b" }]) {
      expect((await query({ ...start, ...patch })).status).toBe(409);
    }
    const grant = (await query({ ...start, source: "user" })).body as { id: string; publisher: string };
    expect(shared.list()).toEqual([]);
    const view = { scope, action: "preview", id: grant.id };
    expect((await query(view)).status).toBe(403);
    const picture = { scope, action: "picture", ...grant, frame };
    expect((await query(picture)).status).toBe(200);
    expect(shared.list()[0]?.shared?.source).toBe("harness");
    state.sdk = false;
    expect((await query(picture)).status).toBe(409);
    state.here = false;
    expect((await query(view)).body).toEqual({ frame });
    for (const key of ["paired", "readOnly", "bridge"] as const) {
      state[key] = true;
      expect((await query(view)).status).toBe(403);
      state[key] = false;
    }
    state.kind = "relay";
    expect((await query(view)).status).toBe(403);
    state.kind = "socket";
    state.origin = false;
    expect((await query(view)).status).toBe(403);
    state.origin = true;
    for (const action of ["input", "read", "navigate", "handBack"]) expect((await query({ ...view, action })).status).toBe(400);
    expect(state.acts).toBe(0);
    expect(state.reads).toBe(0);
    state.sdk = true;
    state.here = true;
    expect((await query({ ...picture, action: "stop" })).status).toBe(200);
    state.sdk = false;
    expect((await query(view)).status).toBe(409);
    const window = (await query({ ...start, source: "harness" })).body as { id: string; publisher: string };
    expect((await query({ ...picture, ...window })).status).toBe(200);
    expect(shared.list()[0]?.shared?.source).toBe("user");
    expect((await query({ ...view, id: window.id })).body).toEqual({ frame });
    state.sdk = true;
    expect((await query({ ...picture, ...window })).status).toBe(409);
  } finally { shared.stop(); }
});

it("accepts a computer viewport only from the local SDK, with no viewer or SDK input channel", async () => {
  const { state, query, shared } = fixture();
  const scope = "computer-view";
  const start = { scope, action: "publish", workspaceId: "w", paneId: "p", tabId: "a", terminalId: "t1", lifetime: "lifetime" };
  try {
    expect((await query(start)).status).toBe(403);
    state.sdk = true;
    state.here = false;
    expect((await query(start)).status).toBe(403);
    state.here = true;
    const grant = (await query(start)).body as { id: string; publisher: string };
    const picture = { scope, action: "picture", ...grant, frame: "data:image/jpeg;base64,/9j/AA==" };
    expect((await query({ ...picture, scope: "browser-tab" })).status).toBe(409);
    expect((await query(picture)).status).toBe(200);
    expect(shared.list()[0]?.shared?.source).toBe("computer");
    const read = { scope: "browser-tab", action: "preview", id: grant.id };
    expect((await query(read)).status).toBe(403);
    state.sdk = false;
    state.here = false;
    expect((await query(read)).body).toEqual({ frame: picture.frame });
    expect((await query({ ...read, action: "input" })).status).toBe(400);
    expect((await query({ ...read, action: "handBack" })).status).toBe(400);
    expect(state.acts).toBe(0);
    shared.close(grant.id);
    expect((await query(read)).status).toBe(409);
  } finally { shared.stop(); }
});

it("permits a private HTTPS owner to publish a chosen screen without granting local SDK or relay access", async () => {
  const { state, query } = fixture();
  const identity = { scope: "workspace-screen", workspaceId: "w", lifetime: "lifetime", tabId: "a", paneId: "p", terminalId: "t1" };
  const publish = { ...identity, action: "publish", preview: true };
  state.here = false;
  expect((await query(publish)).status).toBe(403);
  state.secure = true;
  for (const key of ["paired", "sdk", "readOnly", "bridge"] as const) {
    state[key] = true;
    expect((await query(publish)).status).toBe(403);
    state[key] = false;
  }
  state.kind = "relay";
  expect((await query(publish)).status).toBe(403);
  state.kind = "socket";
  const ready = await query({ ...identity, action: "screens" });
  expect(ready.body).toEqual({ local: false, mayShare: true, screens: [] });
  const grant = (await query(publish)).body as { shareId: string; publisher: string };
  const picture = { ...identity, ...grant, action: "picture", frame: "data:image/jpeg;base64,/9j/AA==" };
  expect((await query(picture)).status).toBe(200);
  state.secure = false;
  expect((await query(picture)).status).toBe(409);
  state.secure = true;
  expect((await query({ ...identity, ...grant, action: "stop" })).status).toBe(200);
});

it("scopes selected screen shares to one workspace, boot, runtime and terminal with no page input or thread dependency", async () => {
  const { state, query } = fixture();
  const scope = { scope: "workspace-screen", workspaceId: "w", lifetime: "lifetime" };
  const identity = { ...scope, tabId: "a", paneId: "p", terminalId: "t1" };
  const read = { ...scope, action: "screens" };
  state.wrongThread = true;
  state.here = false;
  expect((await query({ ...identity, action: "publish" })).status).toBe(403);
  state.here = true;
  const start = (await query({ ...identity, action: "publish", preview: true })).body as { shareId: string; publisher: string };
  const frame = "data:image/jpeg;base64,/9j/AA==";
  expect((await query({ ...identity, ...start, action: "picture", frame })).status).toBe(200);
  state.here = false;
  expect((await query(read)).body).toEqual({ local: false, screens: [{ ...identity, bootId: "boot", preview: true, shareId: start.shareId }] });
  expect((await query({ ...read, workspaceId: "other" })).body).toEqual({ local: false, screens: [] });
  const watch = { ...identity, action: "preview", shareId: start.shareId };
  expect((await query(watch)).body).toEqual({ frame });
  for (const patch of [{ bootId: "old" }, { terminalId: "other" }, { tabId: "old" }, { workspaceId: "other" }, { lifetime: "old" }]) {
    expect((await query({ ...watch, ...patch })).status).toBe(409);
  }
  expect((await query({ ...watch, action: "input" })).status).toBe(400);
  expect(state.acts).toBe(0);
  state.readOnly = true;
  expect((await query(watch)).status).toBe(403);
  state.readOnly = false;
  state.kind = "relay";
  expect((await query(watch)).status).toBe(403);
  state.kind = "socket";
  state.here = true;
  expect((await query({ ...identity, ...start, action: "stop" })).status).toBe(200);
  expect((await query(watch)).status).toBe(409);
});

it("limits the received bytes even when a request has no declared length", async () => {
  const { query, state } = fixture();
  expect((await query({ action: "read", padding: "가".repeat(70_000) })).status).toBe(413);
  expect(state.reads).toBe(0);
});

it("stops waiting for a cold link when the requester leaves", async () => {
  const { state, query } = fixture();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<{ host_id: string }>();
  state.hello = () => { started.resolve(); return pending.promise; };
  const controller = new AbortController();
  const result = query({ action: "connect" }, controller.signal);
  await started.promise;
  controller.abort();
  expect((await result).status).toBe(409);
  pending.resolve({ host_id: "late" });
});

it("blocks stale desktop reads and offers but permits cleanup of the original share", async () => {
  const { state, query } = fixture();
  const start = (await query({ action: "publish", preview: true })).body as { shareId: string; publisher: string };
  const frame = "data:image/jpeg;base64,/9j/AA==";
  expect((await query({ action: "picture", ...start, frame })).status).toBe(200);
  expect((await query({ action: "preview", shareId: start.shareId })).body).toEqual({ frame });
  state.hints = { desktop_ref: { provider: "ovis", share_id: "replacement" } };
  expect((await query({ action: "preview", shareId: start.shareId })).status).toBe(409);
  expect((await query({ action: "stop", ...start })).status).toBe(200);
  state.hints = {};
  const direct = (await query({ action: "publish" })).body as typeof start;
  const offer = { action: "offer", shareId: direct.shareId, sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" };
  const peer = (await query(offer)).body as { peer: string };
  state.hints = { desktop_ref: { provider: "ovis", share_id: start.shareId } };
  expect((await query(offer)).status).toBe(409);
  expect((await query({ action: "receive", shareId: direct.shareId, ...peer })).status).toBe(409);
  expect((await query({ action: "leave", shareId: direct.shareId, ...peer })).status).toBe(200);
  expect((await query({ action: "stop", ...direct })).status).toBe(200);
});

it("requires direct owner access, a current host and a live matching terminal for every frame and input", async () => {
  const { state, query, proof } = fixture();
  const frame = { action: "frame", ...proof };
  expect((await query(frame)).status).toBe(200);
  const input = { ...proof, action: "input", input: { kind: "press", key: "Enter" } };
  expect((await query(input)).status).toBe(200);
  for (const patch of [{ panelId: "other" }, { instanceId: "new" }, { hostId: "old" }, { bootId: "old" },
    { thread: "alias" }, { controlId: "other" }, { lifetime: "old" }]) {
    expect((await query({ ...input, ...patch })).status).toBe(409);
  }
  const previous = { ...state };
  for (const change of [{ owner: false }, { readOnly: true }, { bridge: true }, { drive: false }, { kind: "channel" },
    { kind: "relay" }, { local: false }, { socket: "" }, { live: false }, { instance: "other" }, { controlId: "other" },
    { wrongThread: true }, { status: "archived" }, { off: true }]) {
    Object.assign(state, previous, change);
    expect((await query(frame)).status).not.toBe(200);
    expect((await query(input)).status).not.toBe(200);
    expect(state.acts).toBe(1);
    expect(state.reads).toBe(2);
  }
  Object.assign(state, previous, { lost: true });
  expect(JSON.stringify(await query(frame))).not.toContain("restricted");
});

it("requires a local window to publish and never accepts an agent request as person input", async () => {
  const { state, query, proof } = fixture();
  state.origin = false;
  expect((await query({ action: "handBack", ...proof })).status).toBe(403);
  expect((await query({ action: "publish" })).status).toBe(403);
  state.origin = true;
  state.here = false;
  expect((await query({ action: "publish" })).status).toBe(409);
  state.here = true;
  const start = await query({ action: "publish" });
  expect(start.status).toBe(200);
  const read = await query({ action: "read" });
  expect(read.body).toMatchObject({ desktop_ref: { provider: "ovis" }, browser_ref: { control_id: proof.controlId } });
  expect(JSON.stringify(read.body)).not.toContain("publisher");
});
