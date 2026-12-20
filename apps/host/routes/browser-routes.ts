/**
 * The browser panel routes (packages/protocol/browser-panel.ts): the panels this server keeps for its PCs, opened,
 * shown and closed. The dispatcher's gate ran first: a watching device changes nothing here, and a change comes from
 * this app's own page. A server that manages no PCs has no panels and none of these routes.
 */
import {
  BROWSER_PANEL_ID, BROWSER_PANELS_PATH, isAgentBrowser, sharedTabId,
  type BrowserPanelClosed, type BrowserPanelDisplay, type BrowserPanelList, type BrowserPanelOpened,
} from "../../../packages/protocol/browser-panel.ts";
import {
  ACT_SEGMENT, CONTROL_SEGMENT, HAND_BACK_SEGMENT, INPUT_SEGMENT, KEY_HEADER, VIEWPORT_SEGMENT, agentAction, displayViewport, personInput,
  type ActionResult, type BrowserControl, type ControlStarted, type ControlState,
} from "../../../packages/protocol/browser-control.ts";
import { fromSdkCaller } from "../../../packages/protocol/delegation.ts";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { deviceAuthorizationValue } from "../services/access/auth.ts";
import { isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { ActionFailed, type BrowserControls } from "../services/browser/browser-control.ts";
import { BrowserPanelRefused, type BrowserPanels } from "../services/browser/browser-panels.ts";
import { MachineForwardError } from "../services/machines/port-forward.ts";
import { updateRequestAllowed } from "../services/updates/update-api.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const NO_STORE = { "cache-control": "no-store" };
const fail = (code: string, message: string, status: number): Response => jsonResponse({ error: { code, message } }, status, NO_STORE);
const OPEN_FIELDS = new Set(["machine_id", "pane_id", "url", "profile", "browser", "placement", "existing_panel_id"]);
const agentHere = ({ loopback, forwarded, ctx }: RouteRequest) => loopback && !forwarded && ctx.peer.kind !== "relay";

/** A direct owner window is the only reader of published tab metadata and frames. */
export const sharedTabViewer = (route: RouteRequest) => route.permissions.owner && !route.readOnly && !route.bridgeAuthorized
  && route.ctx.peer.kind === "socket" && !route.pairedDevice && !route.funnel && !fromSdkCaller(route.request.headers)
  && !route.request.headers.has(KEY_HEADER) && stillDrives(route);

/**
 * Whether a request may be the person's side of a control (input, hand-back), never one that carries the agent's key:
 * an Ovis window's (its page's Origin, which admission checked), one through the relay, or one a paired device signs
 * with its own credential and names no SDK caller, as another Ovis that added this PC by its address passes on its
 * window's input (apps/host/services/machines/pc-browser-panels.ts). A program that forges one is not told apart.
 * `device: false`: the Ovis that passes the input on asks the window or the relay of its own callers, never a device
 * credential alone.
 */
export function personCaller({ request, ctx, pairedDevice }: Pick<RouteRequest, "request" | "ctx" | "pairedDevice">, { device = true } = {}): boolean {
  const { headers } = request;
  if (headers.has(KEY_HEADER)) return false;
  if (ctx.peer.kind === "relay" || headers.has("origin")) return true;
  return device && pairedDevice !== null && deviceAuthorizationValue(request) !== undefined && !fromSdkCaller(headers);
}

/**
 * `<id>/control[/act|/input|/hand-back|/viewport]`: an agent's control of the panel's page. Starting and acting need no one's
 * approval: the agent names its pane on this PC, and each action carries the key the start returned.
 */
async function control(route: RouteRequest, controls: BrowserControls, id: string, rest: readonly string[]): Promise<Response> {
  const { request, url, permissions } = route;
  const { method } = request;
  const key = request.headers.get(KEY_HEADER) ?? "";
  // the agent's side: agents run on this PC, so only a caller here (B1's test for a page of this PC's loopback)
  const requireAgent = (): void => { if (!agentHere(route)) throw new BrowserPanelRefused("browser_control_elsewhere"); };
  const person = (): void => { if (!personCaller(route)) throw new BrowserPanelRefused("browser_control_person_only"); };
  const body = async (): Promise<Record<string, unknown> | null> => {
    const value: unknown = await request.json().catch(() => null);
    return isJsonObject(value) ? value : null;
  };
  if (rest.length === 0) {
    setRequestRoute(`${BROWSER_PANELS_PATH}/:id/${CONTROL_SEGMENT}`);
    if (method === "GET") {
      const after = url.searchParams.get("after");
      const seq = after === null ? undefined : Number(after);
      if (seq !== undefined && !Number.isSafeInteger(seq)) return fail("invalid_query", "after is a whole number", 400);
      const state = await controls.state(id, seq, request.signal);
      // a device that only watches sees who holds the page and what was done, never the page
      const framed = url.searchParams.get("frame") !== "0" && !permissions.readOnly;
      return jsonResponse((framed ? state : { ...state, frame: null }) satisfies ControlState, 200, NO_STORE);
    }
    if (method === "POST") {
      requireAgent();
      const given = await body();
      if (given === null || Object.keys(given).some((field) => field !== "pane_id" && field !== "fresh") || typeof given["pane_id"] !== "string" || given["pane_id"] === ""
        || (given["fresh"] !== undefined && typeof given["fresh"] !== "boolean")) {
        return fail("invalid_body", "Expected { pane_id } and, optionally, fresh", 400);
      }
      return jsonResponse(await controls.start(id, given["pane_id"], given["fresh"] === true) satisfies ControlStarted, 200, NO_STORE);
    }
    if (method !== "DELETE") return fail("method_not_allowed", "Use GET, POST or DELETE", 405);
    requireAgent();
    controls.endByAgent(id, key);
    return jsonResponse({ ended: true }, 200, NO_STORE);
  }
  if (rest.length > 1 || ![ACT_SEGMENT, INPUT_SEGMENT, HAND_BACK_SEGMENT, VIEWPORT_SEGMENT].includes(rest[0]!)) return fail("not_found", "not found", 404);
  setRequestRoute(`${BROWSER_PANELS_PATH}/:id/${CONTROL_SEGMENT}/${rest[0]}`);
  if (method !== "POST") return fail("method_not_allowed", "Use POST", 405);
  if (rest[0] === HAND_BACK_SEGMENT) {
    person();
    return jsonResponse({ control: controls.handBack(id) } satisfies { control: BrowserControl }, 200, NO_STORE);
  }
  const given = await body();
  if (rest[0] === VIEWPORT_SEGMENT) {
    person();
    const viewport = displayViewport(given);
    if (!viewport) return fail("invalid_body", "Expected a viewport id and bounded integer dimensions", 400);
    return jsonResponse({ applied: await controls.resizeDisplay(id, viewport, () => !request.signal.aborted && stillDrives(route)) }, 200, NO_STORE);
  }
  if (rest[0] === INPUT_SEGMENT) {
    person();
    const input = personInput(given?.["input"]);
    if (input === null || Object.keys(given ?? {}).length !== 1) return fail("invalid_body", "Expected { input }", 400);
    return jsonResponse({ control: await controls.input(id, input) } satisfies { control: BrowserControl }, 200, NO_STORE);
  }
  requireAgent();
  const action = agentAction(given?.["action"]);
  if (action === null || Object.keys(given ?? {}).length !== 1) return fail("invalid_body", "Expected { action }", 400);
  return jsonResponse({ result: await controls.act(id, key, action) } satisfies { result: ActionResult }, 200, NO_STORE);
}

async function answer(route: RouteRequest, panels: BrowserPanels, controls: BrowserControls | null, rest: readonly string[]): Promise<Response> {
  const { request, url, ctx, permissions, loopback, forwarded } = route;
  const { method } = request;
  if (rest.length === 0) {
    setRequestRoute(BROWSER_PANELS_PATH);
    if (method === "GET") {
      const machine = url.searchParams.get("machine_id") ?? undefined;
      const listed = panels.list(machine);
      if ((machine === undefined || machine === LOCAL_MACHINE) && sharedTabViewer(route)) listed.push(...panels.shared.list());
      return jsonResponse({ panels: listed } satisfies BrowserPanelList, 200, NO_STORE);
    }
    if (method !== "POST") return fail("method_not_allowed", "Use GET or POST", 405);
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body) || Object.keys(body).some((key) => !OPEN_FIELDS.has(key)) || typeof body["pane_id"] !== "string" || body["pane_id"] === ""
      || typeof body["url"] !== "string" || (body["machine_id"] !== undefined && (typeof body["machine_id"] !== "string" || body["machine_id"] === ""))
      || (body["existing_panel_id"] !== undefined && (typeof body["existing_panel_id"] !== "string" || !BROWSER_PANEL_ID.test(body["existing_panel_id"])))
      || (body["browser"] !== undefined && !isAgentBrowser(body["browser"]))
      || (body["profile"] !== undefined && typeof body["profile"] !== "string") || (body["placement"] !== undefined && body["placement"] !== "pane" && body["placement"] !== "tab")) {
      return fail("invalid_body", "Expected { pane_id, url } and optionally machine_id, profile, browser (brave, chrome, chromium or edge) and placement", 400);
    }
    // Only the SDK on this PC can start a browser. Opening a link in the web UI, a
    // forwarded request, or reading a saved panel never loads an external site here.
    // An already running CLI may predate show_for. In that case only a known agent pane
    // can identify the opener. A split or tab made for a page can be an unrelated shell.
    const requested = url.searchParams.get("show_for");
    const legacy = requested === null && route.actor?.tool === "browser.open" && ctx.services.core.machines?.list()
      .find(pc => pc.id === LOCAL_MACHINE)?.snapshot?.panes.some(pane => pane.pane_id === body["pane_id"] && pane.agent);
    const showFor = requested ?? (legacy ? body["pane_id"] : null);
    const display = showFor && body["placement"] && fromSdkCaller(request.headers)
      && agentHere(route) && !route.bridgeAuthorized && !route.pairedDevice && !route.readOnly;
    // Only the local SDK may launch a named browser. The UI may attach a second view to an exact existing panel.
    if (body["browser"] && !display && !body["existing_panel_id"]) throw new BrowserPanelRefused("browser_control_elsewhere");
    const panel = await panels.open({
      existing: body["existing_panel_id"], browser: body["browser"],
      machineId: body["machine_id"] ?? LOCAL_MACHINE, paneId: body["pane_id"], url: body["url"], profile: body["profile"], placement: body["placement"],
      showSite: display ? async id => {
        if (!controls || !stillDrives(route)) throw new BrowserPanelRefused("browser_control_unavailable");
        await controls.showSite(id, showFor);
      } : undefined,
    });
    return jsonResponse({ panel } satisfies BrowserPanelOpened, 200, NO_STORE);
  }
  const id = rest[0]!;
  if (!BROWSER_PANEL_ID.test(id)) return fail("not_found", "not found", 404);
  if (sharedTabId(id)) {
    setRequestRoute(`${BROWSER_PANELS_PATH}/:id`);
    if (rest.length !== 1 || !sharedTabViewer(route)) throw new BrowserPanelRefused("browser_panel_closed");
    const panel = panels.shared.list().find(p => p.id === id);
    if (!panel) throw new BrowserPanelRefused("browser_panel_closed");
    if (method === "GET") return jsonResponse({ panel }, 200, NO_STORE);
    if (method !== "DELETE") return fail("method_not_allowed", "Use GET or DELETE", 405);
    if (!personCaller(route, { device: false })) throw new BrowserPanelRefused("browser_control_person_only");
    return jsonResponse({ panel: panels.shared.close(id, url.searchParams.get("tab_id") ?? undefined) }, 200, NO_STORE);
  }
  if (rest[1] === CONTROL_SEGMENT && controls !== null) return control(route, controls, id, rest.slice(2));
  if (rest.length > 2 || (rest.length === 2 && rest[1] !== "display")) return fail("not_found", "not found", 404);
  if (rest.length === 2) {
    setRequestRoute(`${BROWSER_PANELS_PATH}/:id/display`);
    if (method !== "POST") return fail("method_not_allowed", "Use POST", 405);
    const relay = ctx.peer.kind === "relay";
    const shown = await panels.display(id, { here: loopback && !forwarded && !relay, relay, owner: permissions.owner && updateRequestAllowed(request) }, request.signal);
    return jsonResponse(shown satisfies BrowserPanelDisplay, 200, NO_STORE);
  }
  setRequestRoute(`${BROWSER_PANELS_PATH}/:id`);
  if (method === "GET") return jsonResponse({ panel: panels.get(id) } satisfies BrowserPanelOpened, 200, NO_STORE);
  if (method !== "DELETE") return fail("method_not_allowed", "Use GET or DELETE", 405);
  const closed = await panels.close(id, url.searchParams.get("tab_id") ?? undefined);
  // the tab that let go may be the one its agent drives from, and a panel no tab holds has no page to drive
  controls?.observe();
  return jsonResponse({ panel: closed } satisfies BrowserPanelClosed, 200, NO_STORE);
}

export function browserRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { pathname } = route;
  if (pathname !== BROWSER_PANELS_PATH && !pathname.startsWith(`${BROWSER_PANELS_PATH}/`)) return NO_ROUTE;
  const panels = route.ctx.services.browserPanels;
  if (panels === null) return NO_ROUTE;
  return answer(route, panels, route.ctx.services.browserControls, pathname === BROWSER_PANELS_PATH ? [] : pathname.slice(BROWSER_PANELS_PATH.length + 1).split("/")).catch((error: unknown) => {
    if (error instanceof BrowserPanelRefused) return fail(error.code, error.message, error.status);
    if (error instanceof ActionFailed) return fail("browser_action_failed", error.message, 422);
    if (error instanceof MachineForwardError) return fail(error.code, error.message, 499);
    return errorResponse(error);
  });
}
