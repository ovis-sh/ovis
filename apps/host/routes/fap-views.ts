import { FAP_WHOLE_THREAD } from "../../../packages/protocol/fap-terminal.ts";
import { FAP_VIEWS_PATH, type ScreenIdentity, type ScreenList, type SharedScreen, type ViewSnapshot, type WorkerViews } from "../../../packages/protocol/fap-views.ts";
import { personInput } from "../../../packages/protocol/browser-control.ts";
import { fromSdkCaller } from "../../../packages/protocol/delegation.ts";
import { heldCoreEndpoint } from "../herdr-core/runtime.ts";
import { untilAborted } from "../panes/prompt-answer-keys.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { verifiedTerminal } from "./fap-terminal.ts";
import { personCaller, sharedTabViewer } from "./browser-routes.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";
import { MACHINE_OWNER_HEADER } from "../../../packages/protocol/machines.ts";

const reply = (body: object, code = 200) => jsonResponse(body, code, { "cache-control": "no-store" });
const missing = () => reply({ error: { code: "view_unavailable", message: "This worker view is no longer available." } }, 409);
const denied = () => reply({ error: { code: "owner_only", message: "Use a direct owner connection for worker views." } }, 403);
const actions = new Set(["read", "frame", "input", "handBack", "publish", "stop", "heartbeat", "offer", "answer", "receive", "leave", "picture", "preview"]);
const screenActions = new Set(["publish", "stop", "heartbeat", "offer", "answer", "receive", "leave", "picture", "preview"]);
const MAX_BODY = 200_000;

/** The preview limit also applies to uploads without a Content-Length header. */
async function readBody(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > MAX_BODY) return reply({}, 413);
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        void reader.cancel().catch(() => undefined);
        return reply({}, 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
  finally { reader.releaseLock(); }
}

// A host predating the extension can still use the verified terminal. An explicit but
// contradictory reference must never silently select a page or report on this PC.
function consistent(view: Record<string, unknown>, refs: WorkerViews, name: keyof WorkerViews) {
  if (!Object.hasOwn(view, name)) return true;
  const hint = view[name], local = refs[name];
  return !!local && isJsonObject(hint) && Object.entries(local).every(([field, value]) => hint[field] === value);
}

/** The experiment is off unless this server owns the local view socket.
 * Authentication, host, thread and both terminal labels are checked again on every browser input.
 * The socket only supplies hints. The currently held page decides what the person can see. */
export async function workerViewRoute(route: RouteRequest): Promise<RouteAnswer> {
  if (route.pathname !== FAP_VIEWS_PATH) return NO_ROUTE;
  setRequestRoute(FAP_VIEWS_PATH);
  const { ctx, request } = route;
  const { options, bootId, core, workerViews: broker, browserControls: controls } = ctx.services;
  if (!broker || options.fapDisabled || options.localFiles === false) return reply({ enabled: false }, 404);
  const directOwner = route.permissions.owner && !route.bridgeAuthorized && ctx.peer.kind === "socket";
  const relayedOwner = route.bridgeAuthorized && route.request.headers.get(MACHINE_OWNER_HEADER) === "1" && ctx.peer.kind !== "channel";
  if (route.readOnly || (!directOwner && !relayedOwner) || !stillDrives(route)) return denied();
  if (request.method !== "POST") return reply({}, 405);
  const data = await readBody(request);
  if (data instanceof Response) return data;
  if (!isJsonObject(data) || data.bootId !== bootId || !stillDrives(route)) return missing();
  const { action, hostId, thread } = data;
  const local = route.ownWindow && route.loopback && !route.forwarded && !route.funnel;
  // A signed owner on the private HTTPS address may choose a window on their own device.
  // Neither HTTP, relay, paired device credentials nor an SDK can confer this permission.
  const secureOwner = route.loopback && route.forwarded && !route.funnel && !route.pairedDevice
    && route.access?.level === "full" && route.access.via === "tailscale"
    && request.headers.get("x-forwarded-proto") === "https" && request.headers.get("origin")?.startsWith("https://") === true;
  const mayShare = local || secureOwner;
  if (action === "available") {
    // A relayed owner can watch a view published on the destination PC. The
    // browser picker remains local to the destination and is never offered here.
    const browserTabs = !!ctx.services.browserPanels?.shared && !relayedOwner && sharedTabViewer(route) && personCaller(route, { device: false });
    return reply({ enabled: true, local, browserTabs, ...(browserTabs && route.forwarded && ctx.port && { localPort: ctx.port }) });
  }
  const current = core.sessions.captureLifetime();
  const endpoint = heldCoreEndpoint();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  const allowed = () => !signal.aborted && current() && heldCoreEndpoint() === endpoint && stillDrives(route);
  try {
    if (data.scope === "browser-tab" || data.scope === "computer-view") {
      const shares = ctx.services.browserPanels?.shared;
      const sdk = fromSdkCaller(request.headers);
      const viewer = sharedTabViewer(route) && personCaller(route, { device: false }) || relayedOwner;
      // A harness may send only from its own host. Neither the SDK nor a paired device can watch a person's tab.
      const harness = sdk && route.loopback && !route.forwarded && !route.funnel && !route.pairedDevice;
      if (!shares || !allowed() || !(viewer || harness)) return denied();
      if (action === "publish" && !harness && !mayShare) return denied();
      if (action !== "publish" && action !== "picture" && action !== "stop" && action !== "preview" && action !== "place") return reply({}, 400);
      if ((action === "preview" || action === "place") && !viewer) return denied();
      const roster = await untilAborted(Promise.resolve(core.passiveSnapshot()), signal);
      if (!allowed() || !roster?.herdr_lifetime) return missing();
      // A computer-use tool may publish its own viewport only. Owner devices have no input route.
      if (data.scope === "computer-view" && !harness) return denied();
      const source = data.scope === "computer-view" ? "computer" : harness ? "harness" : "user";
      if (action === "publish") {
        const { workspaceId, tabId, paneId, terminalId, lifetime } = data;
        if (typeof workspaceId !== "string" || typeof tabId !== "string" || typeof paneId !== "string" ||
          typeof terminalId !== "string" || typeof lifetime !== "string") return missing();
        const active = harness && typeof data.taskId === "string"
          ? core.nativeTasks.claimPreview(data.taskId, paneId, workspaceId) : undefined;
        if (data.taskId !== undefined && !active) return missing();
        const created = shares.begin({ source, workspaceId, tabId, paneId, terminalId, lifetime, bootId }, roster, active);
        return created ? reply(created) : missing();
      }
      if (typeof data.id !== "string") return missing();
      if (action === "preview" || action === "place") {
        const result = action === "preview" ? shares.preview(data.id, roster) : shares.place(data.id, roster, data.paneId);
        return result ? reply(result) : missing();
      }
      if (action === "picture" && typeof data.frame !== "string") return reply({}, 400);
      return shares.send(data.id, data.publisher, source, roster, action === "stop" ? null : data.frame) ? reply({}) : missing();
    }
    if (data.scope === "workspace-screen") {
      if ((!personCaller(route, { device: false }) && !relayedOwner) || !allowed() || fromSdkCaller(request.headers)) return denied();
      if (action !== "screens" && (typeof action !== "string" || !screenActions.has(action))) return reply({}, 400);
      // Resolve the workspace and all three terminal identifiers again before giving
      // out even a preview. A relay, a watcher or the SDK cannot publish here.
      if (action === "publish" && !mayShare) return denied();
      const snapshot = await untilAborted(Promise.resolve(core.passiveSnapshot()), signal);
      if (!allowed() || !snapshot?.herdr_lifetime || snapshot.herdr_lifetime !== data.lifetime ||
        !snapshot.workspaces.some(w => w.workspace_id === data.workspaceId)) return missing();
      const host = JSON.stringify(["workspace-screen", bootId, snapshot.herdr_lifetime]);
      const screens: SharedScreen[] = [];
      for (const pane of snapshot.panes) {
        if (pane.workspace_id !== data.workspaceId || !pane.terminal_id || pane.restore_error) continue;
        const identity: ScreenIdentity = { scope: "workspace-screen", bootId, lifetime: snapshot.herdr_lifetime,
          workspaceId: pane.workspace_id, paneId: pane.pane_id, tabId: pane.tab_id, terminalId: pane.terminal_id };
        // This address can never match a whole FAP thread ID on the driver socket.
        const address = JSON.stringify([identity.workspaceId, identity.tabId, identity.paneId, identity.terminalId]);
        if (action === "screens") {
          const share = broker.desktop(host, address);
          if (share) screens.push({ ...identity, shareId: share.share_id, preview: broker.preview(host, address) });
          continue;
        }
        if (identity.paneId !== data.paneId || identity.tabId !== data.tabId || identity.terminalId !== data.terminalId) continue;
        const answer = broker.signal(host, address, data, mayShare);
        return answer ? reply(answer) : missing();
      }
      return action === "screens" ? reply({ local, screens, ...(secureOwner && { mayShare: true }) } satisfies ScreenList) : missing();
    }
    if (action === "connect") {
      if (!allowed()) return missing();
      const hello = await untilAborted(hostBridge().hello(), signal);
      return hello && allowed() && "host_id" in hello && hello.host_id ? reply({ hostId: hello.host_id }) : missing();
    }
    if (typeof action !== "string" || !actions.has(action)) return reply({}, 400);
    if (typeof hostId !== "string" || !hostId || hostId.length > 256 ||
        typeof thread !== "string" || !FAP_WHOLE_THREAD.test(thread) || !allowed()) return missing();
    const result = await hostBridge().callOnHost(hostId, "thread_read", { thread, limit: 1, max_bytes: 1024 }, { signal, allowed });
    if (!allowed() || result.kind !== "ok") return missing();
    const view = result["thread"];
    if (!isJsonObject(view) || view.thread !== thread || (view.status !== "running" && view.status !== "idle")) {
      broker.drop(hostId, thread);
      return missing();
    }
    if (action !== "read" && action !== "frame" && !personCaller(route, { device: false })) return denied();
    if (action !== "read" && action !== "frame" && action !== "input" && action !== "handBack") {
      const desktop = broker.desktop(hostId, thread);
      if (action !== "stop" && action !== "leave" &&
        !consistent(view, desktop ? { desktop_ref: desktop } : {}, "desktop_ref")) return missing();
      const answer = broker.signal(hostId, thread, data, local);
      return answer ? reply(answer) : missing();
    }
    const { terminal } = await verifiedTerminal(route, view, thread, signal, allowed);
    if (!allowed()) return missing();
    const refs = broker.refs(hostId, thread, terminal ? { terminal_id: terminal.terminalId, instance_id: terminal.instanceId } : undefined);
    const live = terminal && controls?.forTerminal(terminal.terminalId);
    const ref = refs.browser_ref;
    const linked = live && ref && consistent(view, refs, "browser_ref") && live.paneId === terminal?.paneId &&
      live.controlId === ref.control_id && live.panelId === ref.panel_id;
    if (!linked) delete refs.browser_ref;
    if (!consistent(view, refs, "artifact_ref")) delete refs.artifact_ref;
    if (!consistent(view, refs, "desktop_ref")) delete refs.desktop_ref;
    if (action === "read") {
      const report = refs.artifact_ref && broker.report(hostId, thread)?.report;
      return reply({ terminal, local, ...refs, ...(typeof view.name === "string" && { name: view.name.slice(0, 128) }),
        ...(broker.preview(hostId, thread) && { preview: true }),
        ...(report && { report: { summary: report.summary, artifacts: report.artifacts } }) } satisfies ViewSnapshot);
    }
    if (!controls || !linked || !ref || data.controlId !== ref.control_id || data.instanceId !== terminal?.instanceId ||
      data.lifetime !== terminal.lifetime || data.panelId !== ref.panel_id) return missing();
    if (action === "input") {
      const input = personInput(data.input);
      if (!input) return reply({}, 400);
      await controls.input(ref.panel_id, input, () => allowed() &&
        controls.forTerminal(terminal.terminalId)?.controlId === ref.control_id);
    } else if (action === "handBack") controls.handBack(ref.panel_id);
    const state = await controls.state(ref.panel_id);
    if (!allowed() || !state.control || controls.forTerminal(terminal.terminalId)?.controlId !== ref.control_id) return missing();
    return reply({ state });
  } catch { return missing(); }
}
