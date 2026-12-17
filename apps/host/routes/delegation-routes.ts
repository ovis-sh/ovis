/**
 * The delegation routes (packages/protocol/delegation.ts): an agent in a pane of this PC hands a task to another pane's
 * agent, reads how it goes, and cancels it; a person sees and cancels them from Chat. And the gate that keeps a
 * delegated task's approvals with its person: while a pane runs one, an agent's answer, text or keys there are refused.
 * The dispatcher's gate ran first: a watching device changes nothing here.
 */
import { sidebarAgents } from "../../../packages/protocol/agent-roster.ts";
import {
  DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATION_REFUSALS, DELEGATION_WAIT_MAX_MS, DELEGATIONS_PATH, SDK_CLIENT_HEADER,
  type DelegateAccepted, type Delegation,
} from "../../../packages/protocol/delegation.ts";
import { DelegationRefused } from "../core/index.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const NO_STORE = { "cache-control": "no-store" };
const refused = (error: DelegationRefused): Response =>
  jsonResponse({ error: { code: `delegation_${error.code}`, message: error.message } }, error.status, NO_STORE);
/** what a person answers in a pane: a card's option, typed text, keys (an approval dialog takes a digit and Enter) */
const PERSON_INPUT = new Set(["/api/pane/prompt/answer", "/api/pane/input", "/api/pane/keys"]);
const MESSAGE_BYTES = 64 * 1024;

async function body(request: Pick<Request, "json">): Promise<Record<string, unknown> | null> {
  const value: unknown = await request.json().catch(() => null);
  return isJsonObject(value) ? value : null;
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
/** an agent's or a script's SDK call (its transport says so), never a person's page or the relay */
const fromSdk = ({ request, ctx }: RouteRequest): boolean => ctx.peer.kind !== "relay" && request.headers.get(SDK_CLIENT_HEADER) === "sdk";

export async function delegationRoutes(route: RouteRequest): Promise<RouteAnswer> {
  const { request, url, pathname, ctx } = route;
  const { delegations, passiveSnapshot } = ctx.services.core;

  if (PERSON_INPUT.has(pathname) && request.method === "POST" && fromSdk(route)) {
    // read from a copy: the route that answers it reads the body again
    const paneId = (await body(request.clone()))?.["pane_id"];
    if (typeof paneId === "string" && delegations.runsDelegated(paneId)) {
      setRequestRoute(pathname);
      return jsonResponse({ error: { code: "delegation_approval", message: DELEGATION_REFUSALS.approval } }, 403, NO_STORE);
    }
    return NO_ROUTE;
  }

  if (pathname === DELEGATIONS_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id") ?? undefined;
    const id = url.searchParams.get("id") ?? undefined;
    const since = Number(url.searchParams.get("since") ?? "NaN");
    const wait = Number(url.searchParams.get("wait_ms") ?? "0");
    if (!Number.isSafeInteger(wait) || wait < 0 || wait > DELEGATION_WAIT_MAX_MS) {
      return badRequest("invalid_query", `wait_ms is a whole number of milliseconds, at most ${DELEGATION_WAIT_MAX_MS}`);
    }
    const read = (): Delegation[] => {
      const listed = delegations.list(paneId);
      return id === undefined ? listed : listed.filter((each) => each.id === id);
    };
    let shown = read();
    // a reader that waits for its tasks to change asks again only once they did: no polling here or there
    if (wait > 0 && Number.isFinite(since)) {
      ctx.timeout(request, Math.ceil(wait / 1000) + 5);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(wait)]);
      while (!signal.aborted && shown.every((each) => each.updated_at <= since)) {
        await delegations.changed(signal);
        shown = read();
      }
    }
    return jsonResponse({ delegations: shown }, 200, NO_STORE);
  }

  if (pathname === DELEGATE_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const given = await body(request);
    if (!given) return badRequest("invalid_body", "send a JSON object");
    const { from, to, target, message, key } = given;
    if (!text(from) || !text(to) || !text(message) || !text(key) || key.length > 128) {
      return badRequest("invalid_delegation", "from, to, message and key are required strings");
    }
    if (new TextEncoder().encode(message).byteLength > MESSAGE_BYTES) return badRequest("invalid_delegation", "the task is too long");
    try {
      const snapshot = await passiveSnapshot();
      const rows = sidebarAgents(snapshot);
      const panes = new Set(snapshot.panes.map((pane) => pane.pane_id));
      if (!panes.has(from) || !panes.has(to)) return jsonResponse({ error: { code: "pane_not_found", message: "Both panes must be open on this PC." } }, 404, NO_STORE);
      const agentOf = (paneId: string) => rows.find((row) => row.pane.pane_id === paneId)?.canonicalAgent ?? null;
      // the target is the send's own check, made again right before the write; without one nothing is sent at all
      if (!text(target) || agentOf(to) === null) throw new DelegationRefused("target_required", 409);
      const status = snapshot.panes.find((pane) => pane.pane_id === to)?.agent_status;
      const { delegation, replayed } = delegations.create(from, to, message, key, { from: agentOf(from), to: agentOf(to), ...(status ? { status } : {}) });
      return jsonResponse({ delegation, ...(replayed ? { replayed: true as const } : {}) } satisfies DelegateAccepted, replayed ? 200 : 201, NO_STORE);
    } catch (error) {
      return error instanceof DelegationRefused ? refused(error) : errorResponse(error);
    }
  }

  if (pathname === DELEGATION_CANCEL_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const given = await body(request);
    if (!given || !text(given["id"])) return badRequest("invalid_cancel", "id is required");
    const by = given["by"];
    // a person's page (or the relay) cancels any task; an agent names its own pane, which must be the delegator's
    const person = !fromSdk(route);
    if (!person && !text(by)) return refused(new DelegationRefused("not_delegator", 403));
    try {
      const delegation = await delegations.cancel(given["id"], person ? undefined : by as string, given["take_back"] === true);
      return jsonResponse({ delegation }, 200, NO_STORE);
    } catch (error) {
      return error instanceof DelegationRefused ? refused(error) : errorResponse(error);
    }
  }
  return NO_ROUTE;
}
