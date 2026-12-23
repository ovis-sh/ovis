import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { connectionData } from "../core/connections.ts";
import { isNextApi } from "../services/access/auth.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/**
 * The one door from this host to the new Ovis (next/server). Who may come in is decided before it, as for every route
 * here; next/ itself knows neither devices nor tokens.
 */
export function nextRoutes({ request, url, pathname, ctx, permissions }: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { next, devices } = ctx.services;
  if (!isNextApi(pathname)) return NO_ROUTE;
  setRequestRoute("/v1");
  if (next === null) return jsonResponse({ error: { code: "not_found", message: "This server shows another machine's terminals" } }, 404);
  if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
    if (!sameOrigin(request)) return jsonResponse({ error: { code: "invalid_origin", message: "Another page asks for this" } }, 403);
    const relay = next.socket(url, !permissions.readOnly);
    if (relay && ctx.upgrade(request, { data: connectionData({ relay, ...permissions.terminalGrant() }) })) return undefined;
    return jsonResponse({ error: { code: "not_found", message: `There is no ${pathname} to connect to like this` } }, 404);
  }
  ctx.timeout(request, 60);
  return next.fetch(request, permissions.streamLifetime(devices)).then((answer) => answer ?? NO_ROUTE);
}
