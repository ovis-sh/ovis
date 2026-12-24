import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { connectionData } from "../core/index.ts";
import { isNextApi } from "../services/access/auth.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { cameBy } from "../services/next-counts.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** Who has no device of their own here: let in because nothing on this PC is locked. */
const OPEN = "open";

/** What the owner of an alert may do now, for next/server: a device paired to watch gets the alert, never its buttons. While a removal could not be written nobody knows whose it was, and only this PC itself is let in. */
export const alertAccess = (devices: Pick<DeviceStore, "gated" | "failsClosed" | "has" | "canDrive">) => (owner: string | null): "all" | "watch" | null =>
  owner === null || (owner === OPEN && !devices.gated) ? "all" : owner === OPEN || devices.failsClosed || !devices.has(owner) ? null : devices.canDrive(owner) ? "all" : "watch";

/**
 * The one door from this host to the new Ovis (next/server). Who may come in is decided before it, as for every route
 * here; next/ itself knows neither devices nor tokens.
 */
export function nextRoutes({ request, url, pathname, ctx, permissions, loopback, requestIngress }: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { next, devices } = ctx.services;
  if (!isNextApi(pathname)) return NO_ROUTE;
  setRequestRoute("/v1");
  if (next === null) return jsonResponse({ error: { code: "not_found", message: "This server shows another machine's terminals" } }, 404);
  // only `upgrade` knows whether it can be one: what comes through the relay has no header that says so
  const relay = next.socket(url, !permissions.readOnly);
  if (relay) {
    if (!sameOrigin(request)) return jsonResponse({ error: { code: "invalid_origin", message: "Another page asks for this" } }, 403);
    if (ctx.upgrade(request, { data: connectionData({ relay, ...permissions.terminalGrant() }) })) return undefined;
  }
  ctx.timeout(request, 60);
  if (pathname === "/v1/counts") {
    const way = requestIngress();
    cameBy(request, way === "direct" ? loopback ? "local" : "lan" : way);
  }
  return next.fetch(request, permissions.streamLifetime(devices), permissions.alertOwner === undefined ? OPEN : permissions.alertOwner, !permissions.readOnly).then((answer) => answer ?? NO_ROUTE);
}
