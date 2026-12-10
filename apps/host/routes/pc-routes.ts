import { badRequest, errorResponse, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { paneContext } from "../agents/common/pane-context.ts";
import { handleMachineFileRequest } from "../services/files/machine-files.ts";
import { ownerAccess } from "../services/access/access.ts";
import { bearerMatches, isSecureRequest, unauthorizedJson } from "../services/access/auth.ts";
import { bridgeIdentity } from "../services/machines/bridge.ts";
import { discoverHerdrSessions } from "../herdr-host/herdr-discovery.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import type { MachineRoster } from "../../../packages/protocol/machines.ts";
import { machineReadError, machineRoster } from "../services/machines/machine-profile.ts";
import { pcLinks } from "../../../packages/protocol/pc-links.ts";
import { listedDevices } from "../services/access/listed-devices.ts";
import { handleMachineRequest, slowMachinePath, windowPcOnly } from "./machine-api.ts";
import { newStreamKey, streamCookie, streamKeys } from "../services/access/devices.ts";
import { machinePairingEvents } from "./machine-pairing-events.ts";
import { RECEIPT_RESUME_ID } from "../../../packages/protocol/receipt-resume.ts";
import { MachineRelay } from "../services/machines/machine-relay.ts";
import { connectionData } from "../core/index.ts";
import { visitSurface } from "../services/telemetry.ts";
import type { TelemetryIngress } from "../../../packages/protocol/telemetry.ts";
import { FAP_SOCKET_PATH, handleFapSocket } from "./fap-routes.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const OTHER_MACHINE_FILES = /^\/api\/(?:fs\/|pane\/(?:files|docs|image)$|workspace\/(?:diff\/|git\/|directories$|pr(?:$|\/)))/;

/** Another PC's files, this PC as another server's bridge, its PCs and their links, and the sockets: the terminal's and the agent link's. */
export async function pcRoutes(route: RouteRequest): Promise<RouteAnswer> {
  const { request, url, headers, ctx, windowPcAction, access, bridgeAuthorized, loopback, requestIngress, ownWindow, windowCredential, joinViewer, untilRefused, profileRoster, engineRefusal, readOnly, portalRecheckMs } = route;
  let { pathname } = route;
  const { options, token, bootId, devices, preferences, herdrSidebar, browserSnapshot, seen } = ctx.services;
  const { sidecar, clientSnapshot, machines } = ctx.services.core;
  // the panes' files are on another machine: this disk's would be shown, listed, diffed or written as theirs,
  // so what is read there is read there (herdr-core/machine-files.ts), and the rest is refused
  if (options.localFiles === false && OTHER_MACHINE_FILES.test(pathname)) {
    setRequestRoute(pathname);
    const paneCwd = (paneId: string) => paneContext(paneId).then((context) => context.cwd, () => null);
    try {
      const served = options.machineFiles ? await handleMachineFileRequest(request, url, pathname, options.machineFiles(), paneCwd) : null;
      if (served !== null) return served;
    } catch (error) { return errorResponse(error); }
    return jsonResponse({ error: { code: "unsupported", message: "Diffs, git, edits and searches of another machine of herdr-core are not reachable from Ovis yet" } }, 501);
  }

  if (pathname === "/api/bridge") {
    setRequestRoute(pathname);
    const discover = url.searchParams.get("discover") === "herdr";
    // discovery is the owner's (a paired driving device, their Tailscale login, this PC) or the bridge token's, on a
    // tokenless installation too; the identity alone stays the bridge token's there
    if (discover && !bridgeAuthorized && !ownerAccess(access)) return jsonResponse({ error: { code: "forbidden", message: "Only the owner can discover this PC's sessions" } }, 403);
    if (token === "" && !bridgeAuthorized && !discover) return unauthorizedJson();
    try {
      const identity = await bridgeIdentity(sidecar);
      return jsonResponse(discover ? { ...identity, found_herdr_sessions: await discoverHerdrSessions() } : identity);
    } catch (error) { return errorResponse(error); }
  }
  if (profileRoster || pathname === "/api/pc-links") {
    setRequestRoute(pathname);
    if (!sameOrigin(request)) return jsonResponse({ error: { code: "invalid_origin", message: "Use PC controls from this app" } }, 403);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const links = pathname === "/api/pc-links";
    if (links && !ownWindow && (access.level !== "full" || !access.device)) return unauthorizedJson("pairing_required");
    let roster: MachineRoster | undefined;
    if (profileRoster) {
      try {
        roster = await machineRoster(url, async () => browserSnapshot(await clientSnapshot()), { bootId, serverId: ctx.services.relay.serverId() }, options.machineEngine ?? "herdr", engineRefusal);
      } catch (error) { return machineReadError(error, options.machineEngine ?? "herdr", engineRefusal); }
      if (!links) return jsonResponse(roster, 200, { "cache-control": "no-store" });
    }
    if (devices.error !== null) return jsonResponse({ error: { code: "device_store_unavailable", message: "Device list unavailable" } }, 503);
    return jsonResponse(pcLinks(roster?.machines ?? machines?.list() ?? [], listedDevices(devices, access, () => ctx.services.relay.connections())), 200, { "cache-control": "no-store" });
  }
  if (pathname === "/api/machines" || pathname.startsWith("/api/machines/")) {
    if (!machines) return jsonResponse({ error: { code: "bridge_only", message: "Manage PCs on the connection server" } }, 404);
    if (pathname.startsWith("/api/machines/local/")) {
      if (!sameOrigin(request) || (request.method !== "GET" && request.headers.get("x-herdr-machine") !== "1")) return jsonResponse({ error: { code: "invalid_origin", message: "Use PC controls from this app" } }, 403);
      pathname = pathname.replace("/api/machines/local/", "/api/");
      if (!/^\/api\/(session|agents|agent-catalog$|agent-catalog\/(?:install|sign-in)$|integrations|pane\/|workspace\/|worktree\/|tab\/|layout\/ratio$|agent\/(?:rename|commands)$|plugins\/actions$|plugin\/action$|sessions\/(?:history|resume)$)/.test(pathname)) return badRequest("invalid_route", "Unknown PC endpoint");
      url.pathname = pathname;
      route.pathname = pathname;
    } else {
      // a worktree made with an agent waits on git and then agent.start, up to 150 s on the PC, and a
      // resume on agent.start and then its store check (machine-api.ts slowMachinePath)
      // a move's install there is waited for 200 s (machine-api.ts), and so is that PC's comparison with another PC of
      // the account (it holds it 180 s): this connection is held a little longer still
      const machinePathAsked = pathname.split("/").slice(4).join("/");
      ctx.timeout(request, pathname === "/api/machines/events" || windowPcAction === "signs" ? 0 : machinePathAsked === "runtime/move/install" || machinePathAsked === "machines/relay/account/pair" ? 210 : slowMachinePath(machinePathAsked) || pathname === "/api/machines/relay/account/pair" ? 180 : 80);
      const deviceId = access.level === "full" ? access.device?.id : undefined;
      // Tabs opening at once each get a cookie of their own name; a later pairing carries all of them.
      const presentedKeys = streamKeys(request);
      const issuedKey = presentedKeys.length === 0 && pathname === "/api/machines/events" ? newStreamKey() : null;
      const keys = issuedKey === null ? presentedKeys : [issuedKey];
      const openAccess = access.level === "full" && access.via === "open";
      const pairings = machinePairingEvents(ctx, access, keys, joinViewer);
      // a stream ends with what let it in: a device's revoke, the gate closing on one the open LAN let in, Portal's recheck
      const endsWith = deviceId ? (close: () => void) => devices.onRevoke(deviceId, close) : openAccess ? (close: () => void) => devices.endWithGate(close) : portalRecheckMs !== undefined ? (close: () => void) => { const timer = setTimeout(close, portalRecheckMs); return () => clearTimeout(timer); } : undefined;
      // and with a lock, when what let it in is a grant the lock refuses, or with a block of the tailnet node it came from
      const ends = untilRefused === undefined ? endsWith : (close: () => void) => { const stops = [untilRefused(close), endsWith?.(close)]; return () => { for (const stop of stops) stop?.(); }; };
      const response = await handleMachineRequest(request, machines, ends, preferences, readOnly, herdrSidebar, seen, pairings, ctx.relayBodyBudget, ownerAccess(access), devices.opensAll(), devices, ctx.port, windowCredential);
      response.headers.set("cache-control", "no-store");
      if (issuedKey !== null && response.ok) response.headers.append("set-cookie", streamCookie(issuedKey, isSecureRequest(request)));
      return response;
    }
  }
  if (pathname === "/ws") {
    setRequestRoute(pathname);
    if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
    const deviceId = access.level === "full" ? access.device?.id : undefined;
    const recheck = portalRecheckMs === undefined ? {} : { recheckMs: portalRecheckMs };
    const machineId = url.searchParams.get("machine_id");
    const browser = url.searchParams.get("receipt_resume_id");
    const commandBrowser = browser && RECEIPT_RESUME_ID.test(browser) ? browser : undefined;
    if (machineId && machineId !== "local") {
      if (access.level === "none") return unauthorizedJson(access.reason);
      if (!windowCredential && machines?.ownWindowDrives(machineId)) return windowPcOnly();
      if (!machines?.endpoint(machineId)) return jsonResponse({ error: { code: "machine_offline", message: "This PC is disconnected" } }, 503);
      // whose receipts these are: the paired device, else the Portal user or Tailscale login the request proved
      const principal = deviceId !== undefined ? JSON.stringify(["device", deviceId])
        : access.portal ? JSON.stringify(["portal", access.portal.method, access.portal.user])
        : access.login !== undefined ? JSON.stringify(["tailscale", access.login.toLowerCase()]) : undefined;
      let relay: MachineRelay | undefined;
      try {
        const watch = readOnly;
        relay = new MachineRelay(machines, machineId, watch, browserSnapshot,
          (browser) => ctx.services.relayReceiptIds.scope(machineId, principal, browser), commandBrowser);
        await relay.ready;
        const upgraded = ctx.upgrade(request, { headers, data: connectionData({ relay, deviceId, readOnly: watch, ...(access.level === "full" && access.via === "open" ? { open: true } : {}), ...recheck, ...(untilRefused ? { untilLock: untilRefused } : {}) }) });
        if (upgraded) return undefined;
        relay.close();
      } catch { relay?.close(); return new Response("remote websocket unavailable", { status: 502 }); }
      return new Response("websocket upgrade required", { status: 426 });
    }
    // what the daily active message counts of this visit: the page's kind of screen and the way it came in;
    // nothing for another server's bridge, or for a surface no page names (visitSurface)
    const surface = bridgeAuthorized ? false : visitSurface(url.searchParams.get("surface"));
    const observed = surface === false ? undefined : requestIngress(false);
    const ingress: TelemetryIngress | undefined = observed === "direct" ? (loopback ? "local" : "lan") : observed;
    // Reuse the terminal socket for the same authorized event document as /api/machines/events.
    const useMachineEvents = machines && !bridgeAuthorized && process.env["OVIS_MACHINE_EVENTS_WS"] !== "0";
    const presentedKeys = streamKeys(request);
    const issuedKey = useMachineEvents && presentedKeys.length === 0 ? newStreamKey() : null;
    const keys = issuedKey === null ? presentedKeys : [issuedKey];
    if (issuedKey !== null) headers.append("set-cookie", streamCookie(issuedKey, isSecureRequest(request)));
    const openAccess = access.level === "full" && access.via === "open";
    const machineEvents = useMachineEvents ? {
      manager: machines, preferences, herdrSidebar, seen,
      ...(windowCredential ? {} : { hidden: (id: string) => machines.ownWindowDrives(id) }),
      pairings: machinePairingEvents(ctx, access, keys, joinViewer),
    } : undefined;
    const managedReceipts = options.bridgeOnly === true && ctx.peer.kind !== "relay" && bearerMatches(request, token);
    const upgraded = ctx.upgrade(request, { headers, data: connectionData({ machineEvents, deviceId, commandBrowser, managedReceipts, ...(ctx.peer.kind === "relay" && ctx.peer.device.id === deviceId && ctx.peer.key ? { provedKey: ctx.peer.key } : {}), readOnly, ...(openAccess && !bridgeAuthorized ? { open: true } : {}), bridge: bridgeAuthorized, ...(surface ? { surface } : {}), ...(ingress === undefined ? {} : { ingress }), ...recheck, ...(untilRefused ? { untilLock: untilRefused } : {}) }) });
    if (upgraded) return undefined;
    return new Response("websocket upgrade required", { status: 426 });
  }
  if (pathname === FAP_SOCKET_PATH) {
    setRequestRoute(pathname);
    const deviceId = access.level === "full" ? access.device?.id : undefined;
    return handleFapSocket(request, access, (owner) =>
      ctx.upgrade(request, { headers, data: connectionData({ relay: owner, deviceId, readOnly: false, ...(untilRefused ? { untilLock: untilRefused } : {}) }) }));
  }
  return NO_ROUTE;
}
