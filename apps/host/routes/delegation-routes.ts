/**
 * The delegation routes (packages/protocol/delegation.ts): an agent in a pane of this PC hands a task to another pane's
 * agent, reads how it goes, and cancels it; a person sees and cancels them from Chat. The host makes each task whole:
 * it pins the target, sends once, and answers once that send ended. And the gate that keeps a delegated task's
 * approvals with its person: while a pane runs one, an SDK call's answer, text or keys there are refused.
 * The dispatcher's gate ran first: a watching device changes nothing here.
 */
import {
  DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATION_REFUSALS, DELEGATION_WAIT_MAX_MS, DELEGATIONS_PATH, SDK_CLIENT_HEADER,
  type DelegateAccepted, type Delegation,
} from "../../../packages/protocol/delegation.ts";
import { agentOf, DelegationRefused, pinTarget } from "../core/index.ts";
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
/** an agent's or a script's SDK call (its transport says so, kept by a PC's proxy), never a person's page or the relay */
const fromSdk = ({ request, ctx }: RouteRequest): boolean => ctx.peer.kind !== "relay" && request.headers.get(SDK_CLIENT_HEADER) === "sdk";

export async function delegationRoutes(route: RouteRequest): Promise<RouteAnswer> {
  const { request, url, pathname, ctx } = route;
  const { delegations } = ctx.services.core;

  if (PERSON_INPUT.has(pathname)) {
    // with no task open nothing is read here at all
    if (request.method !== "POST" || !fromSdk(route) || !delegations.open()) return NO_ROUTE;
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
        const changed = delegations.changed(signal);
        if (changed === false) break;
        await changed;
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
    return delegate(route, given);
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
    // `by` is what the caller says it is, as the SDK header is: the check keeps honest agents apart, it proves nothing
    try {
      const delegation = await delegations.cancel(given["id"], person ? undefined : by as string, given["take_back"] === true);
      return jsonResponse({ delegation }, 200, NO_STORE);
    } catch (error) {
      return error instanceof DelegationRefused ? refused(error) : errorResponse(error);
    }
  }
  return NO_ROUTE;
}

/** One request, one task: pinned, recorded and sent here, answered once its send ended. */
async function delegate(route: RouteRequest, given: Record<string, unknown>): Promise<Response> {
  const { request, ctx } = route;
  const { delegations, passiveSnapshot } = ctx.services.core;
  const { from, to, target, message, key } = given;
  if (!text(from) || !text(to) || !text(message) || !text(key) || key.length > 128 || (target !== undefined && !text(target))) {
    return badRequest("invalid_delegation", "from, to, message and key are required");
  }
  if (new TextEncoder().encode(message).byteLength > MESSAGE_BYTES) return badRequest("invalid_delegation", "the task is too long");
  // what the key stands for: the same request under it is answered, never sent again; another is refused
  const asked = ["to", to, target ?? null, message];
  ctx.timeout(request, 90);
  try {
    // taken before the panes are read: a pane that moves or ends from here on refuses the task (delegations.ts)
    const seen = delegations.mark();
    const snapshot = await passiveSnapshot();
    const source = snapshot.panes.find((pane) => pane.pane_id === from);
    if (!source?.terminal_id || !snapshot.panes.some((pane) => pane.pane_id === to)) {
      return jsonResponse({ error: { code: "pane_not_found", message: "Both panes must be open on this PC." } }, 404, NO_STORE);
    }
    const asker = { pane: from, terminal: source.terminal_id };
    const before = delegations.replay(asker, key, asked);
    if (before) return await answer(delegations, before);
    const pinned = await pinTarget(snapshot, to);
    if (!pinned) throw new DelegationRefused("target_required", 409);
    // a selection the caller made before: a pane that shows another conversation by now is not the one it chose
    if (target !== undefined && target !== pinned.pin.binding) {
      return jsonResponse({ error: { code: "pending_target_changed", message: "That pane shows another conversation now. List the sessions again." } }, 409, NO_STORE);
    }
    const made = delegations.delegate(asker, to, message, key, asked, { from: agentOf(snapshot, from), to: pinned.agent, status: pinned.status }, pinned.pin, seen);
    return await answer(delegations, made);
  } catch (error) {
    return error instanceof DelegationRefused ? refused(error) : errorResponse(error);
  }
}

async function answer(delegations: RouteRequest["ctx"]["services"]["core"]["delegations"], made: { delegation: Delegation; sent: Promise<void>; replayed: boolean }): Promise<Response> {
  await made.sent;
  return jsonResponse({ delegation: delegations.get(made.delegation.id) ?? made.delegation, ...(made.replayed ? { replayed: true as const } : {}) } satisfies DelegateAccepted,
    made.replayed ? 200 : 201, NO_STORE);
}
