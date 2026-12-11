import { ownerAccess } from "../services/access/access.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { DEFAULT_PORT } from "../../../packages/protocol/protocol.ts";
import { MOVE_SUGGESTION_PATH, type MoveSuggestionFacts } from "../../../packages/protocol/runtime-move.ts";
import { moveTried } from "../services/machines/move-history.ts";
import { defaultStateDir } from "../services/notify/push.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** What the one-time move suggestion needs beyond the move's own plan: whether a move was ever tried on this PC. The owner's alone. */
export function moveSuggestionRoutes(route: RouteRequest): RouteAnswer {
  const { request, pathname, ctx, access } = route;
  if (pathname !== MOVE_SUGGESTION_PATH) return NO_ROUTE;
  setRequestRoute(pathname);
  if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
  if (!ownerAccess(access)) return jsonResponse({ error: { code: "forbidden", message: "only the owner's own devices can read this PC's move history" } }, 403);
  const facts: MoveSuggestionFacts = { tried: moveTried(ctx.services.options.stateDir ?? defaultStateDir(), ctx.port ?? DEFAULT_PORT) };
  return jsonResponse(facts, 200, { "cache-control": "no-store" });
}
