/**
 * The route table of handleRequest (dispatch.ts): for each method and path, which handler answers, in which order the
 * handlers before it are asked, what the request log names its route (setRequestRoute), and the status. It pins the
 * dispatcher's own order and first match, so moving its route groups to files of their own can be checked against it.
 *
 * Every handler dispatch.ts hands a request to is replaced for the test: one that answers a path of its own alone
 * answers with status 299, one the dispatcher asks in turn (it answers only the paths it knows) answers nothing, so the
 * next is asked. What a handler does inside is its own tests'. A row's trace lists the handlers asked, with the path
 * each was given, and every idle timeout and upgrade the dispatcher set on the way.
 */
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.ts";
import { handleRequest, type ServerContext } from "./dispatch.ts";
import * as machineProfile from "../services/machines/machine-profile.ts";
import * as workspaceRoutes from "./workspace-routes.ts";
import * as alertWebhook from "../services/notify/alert-webhook.ts";
import * as paneRoutes from "./pane-routes.ts";
import * as integrationsRoutes from "./integrations-routes.ts";
import * as auth from "../services/access/auth.ts";
import * as devicesModule from "../services/access/devices.ts";
import * as preferencesModule from "../services/preferences.ts";
import * as seenModule from "../services/notify/seen.ts";
import * as tailscale from "../services/access/tailscale.ts";
import * as tailnetNodes from "../services/access/tailnet-nodes.ts";
import * as staticRoutes from "./static.ts";
import * as tasksRoutes from "./tasks-routes.ts";
import * as planRoutes from "./plan-routes.ts";
import * as claudeArtifacts from "../agents/claude/claude-artifacts.ts";
import * as ompBtw from "../agents/omp/omp-btw.ts";
import * as sideQuestion from "../panes/side-question.ts";
import * as paneModel from "../panes/pane-model.ts";
import * as agentsRoutes from "./agents-routes.ts";
import * as agentCatalogRoutes from "./agent-catalog-routes.ts";
import * as fileRoutes from "./file-routes.ts";
import * as machineFiles from "../services/files/machine-files.ts";
import * as backgroundAgent from "../panes/background-agent.ts";
import * as herdrClient from "../herdr/client.ts";
import * as pushModule from "../services/notify/push.ts";
import * as prompt from "../panes/prompt.ts";
import * as updateApi from "../services/updates/update-api.ts";
import * as herdrUpdate from "../services/updates/herdr-update.ts";
import * as portal from "../services/access/portal.ts";
import * as relayRoutes from "../relay/routes.ts";
import * as pendingRoutes from "../account/pending-routes.ts";
import * as accountRoutes from "../account/routes.ts";
import * as telemetry from "../services/telemetry.ts";
import * as usageModule from "../services/usage/usage.ts";
import * as systemStats from "../services/system-stats.ts";
import * as userFonts from "../services/user-fonts.ts";
import * as voiceModule from "../services/voice.ts";
import * as bridge from "../services/machines/bridge.ts";
import * as herdrDiscovery from "../herdr-host/herdr-discovery.ts";
import * as machineApi from "./machine-api.ts";
import * as joinNotices from "../services/access/join-notices.ts";
import * as sessionHistory from "./session-history-routes.ts";
import * as herdrUi from "../herdr-host/herdr-ui.ts";
import * as fapRoutes from "./fap-routes.ts";
import * as pluginRoutes from "./plugin-routes.ts";

/** answers a path of its own alone: the row ends with it */
const ANSWERS = 299;
const answer = () => new Response(null, { status: ANSWERS });

let trace: string[] = [];
let asked = "";
/**
 * A handler's name, with each route path it was handed (a URL by its path) that is not the path the request asked:
 * the one a route rewrote before handing it on.
 */
const called = (name: string, args: readonly unknown[]) => {
  const paths = args.flatMap((arg) => arg instanceof URL ? [arg.pathname] : typeof arg === "string" ? [arg] : [])
    .filter((path) => /^\/(?:api\/|ws(?:\/|$))/.test(path) && path !== asked);
  trace.push(paths.length === 0 ? name : `${name}(${paths.join(",")})`);
};
type Module = Record<string, any>;
function answering(module: Module, name: string, result: () => unknown = answer, label = name) {
  spyOn(module, name).mockImplementation((...args: unknown[]) => { called(label, args); return result(); });
}
function passing(module: Module, name: string, label = name) {
  spyOn(module, name).mockImplementation(async (...args: unknown[]) => { called(label, args); return undefined; });
}
function failing(module: Module, name: string, label = name) {
  spyOn(module, name).mockImplementation(async (...args: unknown[]) => { called(label, args); throw new Error("pinned"); });
}

const stateDir = mkdtempSync(join(tmpdir(), "ovis-dispatch-table-"));
const TOKEN = "dispatch-table-token";
let app: ReturnType<typeof createServer>;
let origin = "";

beforeAll(() => {
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: TOKEN, tailscaleOwner: null, machines: true, sidecar: false, accountService: { url: "off" } });
  origin = `http://127.0.0.1:${app.port}`;
  for (const [module, name] of [
    [machineApi, "handleMachineRequest"], [fapRoutes, "handleFapSocket"], [auth, "handleAuthRequest"], [pendingRoutes, "handlePendingRequest"],
    [joinNotices, "handleJoinSeen"], [tailnetNodes, "handleTailnetNodeRequest"], [devicesModule, "handleDeviceRequest"],
    [updateApi, "handleUpdateRequest"], [herdrUpdate, "handleHerdrUpdateRequest"], [portal, "handlePortalRequest"],
    [accountRoutes, "handleAccountRequest"], [relayRoutes, "handleRelayRequest"], [telemetry, "handleTelemetryRequest"],
    [preferencesModule, "handlePreferencesRequest"], [seenModule, "handleSeenRequest"], [systemStats, "handleSystemRequest"],
    [userFonts, "handleUserFontsRequest"], [usageModule, "handleUsageRequest"], [usageModule, "handleStatuslineRequest"],
    [voiceModule, "handleVoiceRequest"], [alertWebhook, "handleAlertWebhookRequest"], [backgroundAgent, "handleBackgroundAgentRequest"],
    [sessionHistory, "handleSessionHistoryRequest"], [sessionHistory, "handleSessionResumeRequest"], [staticRoutes, "serveStatic"],
    [machineFiles, "handleMachineFileRequest"],
  ] as const) answering(module, name);
  answering(bridge, "bridgeIdentity", async () => ({ pinned: true }));
  answering(herdrDiscovery, "discoverHerdrSessions", async () => []);
  answering(tailscale, "remoteAccess", async () => ({ pinned: true }));
  answering(herdrUi, "readHerdrUi", () => ({ pinned: true }));
  answering(machineProfile, "machineRoster", async () => ({ machines: [] }));
  answering(tailscale, "openTailscaleApp", () => ({ ok: false, code: "tailscale_app_missing" }));
  failing(tailscale, "serveTailscale");
  failing(herdrClient, "ping");
  // the stand-ins that fail are answered as an internal error, which errorResponse logs: the row's status says it
  spyOn(console, "error").mockImplementation(() => {});
  for (const [module, name] of [
    [pushModule, "handlePushRequest"], [agentsRoutes, "handleAgentsRequest"], [agentCatalogRoutes, "handleAgentCatalogRequest"],
    [integrationsRoutes, "handleIntegrationsRequest"], [fileRoutes, "handleFileRequest"], [workspaceRoutes, "handleWorkspaceRequest"],
    [pluginRoutes, "handlePluginRequest"], [paneRoutes, "handlePaneRequest"], [tasksRoutes, "handleTasksRequest"],
    [planRoutes, "handlePlanRequest"], [claudeArtifacts, "handleArtifactsRequest"], [ompBtw, "handleBtwRequest"],
    [sideQuestion, "handleSideQuestionRequest"], [paneModel, "handlePaneModelRequest"], [prompt, "handlePromptRequest"],
  ] as const) passing(module, name);
  const { services } = app.context;
  for (const [service, label, name] of [
    [services.clientConnectionLog, "clientConnectionLog", "handle"], [services.usageAccounts, "usageAccounts", "handle"],
    [services.usageLogin, "usageLogin", "handle"], [services.usageLogin, "usageLogin", "handlePrompt"], [services.cliProxyRoutes, "cliProxyRoutes", "handle"],
  ] as const) answering(service as unknown as Module, name, answer, `${label}.${name}`);
  passing(services.agentInstaller as unknown as Module, "handle", "agentInstaller.handle");
  failing(services.core as unknown as Module, "clientSnapshot", "core.clientSnapshot");
});

afterAll(async () => {
  mock.restore();
  await app.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

type Caller = "owner" | "anon";
/** the owner: this PC's own loopback with the access token; anon: a LAN address with no credential */
async function row(caller: Caller, method: string, path: string): Promise<string> {
  trace = [];
  asked = new URL(path, origin).pathname;
  const context: ServerContext = {
    ...app.context,
    requestIP: () => ({ address: caller === "owner" ? "127.0.0.1" : "192.168.1.20" }),
    timeout: (_request, seconds) => { trace.push(`timeout(${seconds})`); },
    upgrade: () => { trace.push("upgrade"); return false; },
  };
  const host = new URL(origin).host;
  const headers: Record<string, string> = { host, origin, "x-herdr-machine": "1", "content-type": "application/json", ...(caller === "owner" ? { authorization: `Bearer ${TOKEN}` } : {}) };
  const response = await handleRequest(new Request(`${origin}${path}`, { method, headers, ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }) }), context);
  const lines = readFileSync(join(stateDir, "http-requests.jsonl"), "utf8").trim().split("\n");
  const logged = JSON.parse(lines[lines.length - 1]!) as { route: string; status: number };
  return `${caller} ${method} ${path} => ${response?.status ?? "upgrade"} ${logged.route}${trace.length === 0 ? "" : ` ${trace.join(" ")}`}`;
}

const REQUESTS: readonly (readonly [Caller, string, string])[] = [
  // refused or answered before any route
  ["owner", "GET", "/api/account/approval"],
  ["anon", "GET", "/api/session"],
  ["anon", "GET", "/ws"],
  ["anon", "GET", "/api/health"],
  ["anon", "GET", "/api/auth"],
  ["anon", "POST", "/api/devices/pair"],
  ["anon", "GET", "/"],
  ["owner", "GET", "/api/access/tailscale/serve"],
  ["owner", "POST", "/api/access/tailscale/open"],
  ["owner", "GET", "/api//session"],
  // this PC and the PCs it reaches
  ["owner", "GET", "/api/bridge"],
  ["owner", "GET", "/api/bridge?discover=herdr"],
  ["owner", "GET", "/api/pc-links"],
  ["owner", "POST", "/api/pc-links"],
  ["owner", "GET", "/api/machines"],
  ["owner", "GET", "/api/machines/events"],
  ["owner", "POST", "/api/machines/relay/account/pair"],
  ["owner", "POST", "/api/machines/m1/runtime/move/install"],
  ["owner", "POST", "/api/machines/m1/workspace/create"],
  ["owner", "GET", "/api/machines/local/session"],
  ["owner", "GET", "/api/machines/local/pane/snapshot"],
  ["owner", "GET", "/api/machines/local/agents"],
  ["owner", "GET", "/api/machines/local/unknown"],
  ["owner", "GET", "/ws"],
  ["owner", "GET", "/ws?machine_id=m1"],
  ["owner", "GET", "/ws/fap"],
  // sign-in, devices, updates, Portal, the account and the relay
  ["owner", "GET", "/api/auth"],
  ["owner", "DELETE", "/api/auth"],
  ["owner", "GET", "/api/devices/pending"],
  ["owner", "GET", "/api/devices/joins/seen"],
  ["owner", "GET", "/api/devices/tailnet-nodes"],
  ["owner", "GET", "/api/devices"],
  ["owner", "POST", "/api/devices/pair"],
  ["owner", "GET", "/api/updates"],
  ["owner", "POST", "/api/updates/install"],
  ["owner", "POST", "/api/herdr/update"],
  ["owner", "GET", "/api/portal"],
  ["owner", "GET", "/api/portal/status"],
  ["owner", "GET", "/api/account/status"],
  ["owner", "POST", "/api/account/ssh-add"],
  ["owner", "GET", "/api/relay"],
  ["owner", "GET", "/api/relay/pairings"],
  // the PC's own services
  ["owner", "POST", "/api/connection-diagnostics"],
  ["owner", "POST", "/api/telemetry"],
  ["owner", "GET", "/api/preferences"],
  ["owner", "GET", "/api/seen"],
  ["owner", "GET", "/api/system"],
  ["owner", "GET", "/api/fonts"],
  ["owner", "GET", "/api/fonts/a.woff2"],
  ["owner", "GET", "/api/usage"],
  ["owner", "GET", "/api/usage/peer"],
  ["owner", "POST", "/api/usage/peer"],
  ["owner", "GET", "/api/usage/accounts"],
  ["owner", "POST", "/api/usage/statusline"],
  ["owner", "POST", "/api/usage/login"],
  ["owner", "POST", "/api/usage/login/prompt"],
  ["owner", "POST", "/api/usage/login/code"],
  ["owner", "POST", "/api/usage/login/cancel"],
  ["owner", "GET", "/api/cliproxy"],
  ["owner", "GET", "/api/cliproxy/status"],
  ["owner", "GET", "/api/voice"],
  ["owner", "POST", "/api/voice/transcribe"],
  ["owner", "GET", "/api/alerts/webhook"],
  ["owner", "POST", "/api/alerts/webhook/test"],
  ["owner", "GET", "/api/push"],
  ["owner", "POST", "/api/push/subscribe"],
  ["owner", "GET", "/api/health"],
  ["owner", "GET", "/api/health?scope=bridge"],
  // the runtime and its move
  ["owner", "GET", "/api/runtime"],
  ["owner", "POST", "/api/runtime"],
  ["owner", "GET", "/api/runtime/move/install"],
  ["owner", "POST", "/api/runtime/move/stop"],
  ["owner", "POST", "/api/runtime/move/stop-all"],
  ["owner", "GET", "/api/runtime/move"],
  ["owner", "GET", "/api/herdr-ui"],
  ["owner", "POST", "/api/herdr-ui"],
  ["owner", "GET", "/api/access"],
  ["owner", "GET", "/api/session"],
  // the handlers asked in turn, then the last word
  ["owner", "GET", "/api/agents"],
  ["owner", "POST", "/api/pane/prompt"],
  ["owner", "GET", "/api/pane/background-agent"],
  ["owner", "GET", "/api/sessions/history"],
  ["owner", "POST", "/api/sessions/resume"],
  ["owner", "GET", "/api/agents/models"],
  ["owner", "GET", "/api/agents/models?agent="],
  ["owner", "GET", "/api/nothing-here"],
  ["owner", "GET", "/"],
  ["owner", "GET", "/assets/app.js"],
];

/** the handlers the dispatcher asks in turn, each answering only the paths it knows, up to the tasks */
const ASKED = "handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest handleWorkspaceRequest handlePluginRequest handlePaneRequest handleTasksRequest";
/** and the next ones it asks */
const ASKED_AFTER_TASKS = "handlePlanRequest handleArtifactsRequest handleBtwRequest handleSideQuestionRequest";

const EXPECTED: readonly string[] = [
  "owner GET /api/account/approval => 404 unmatched",
  "anon GET /api/session => 401 auth-refusal",
  "anon GET /ws => 401 auth-refusal",
  "anon GET /api/health => 500 /api/health ping",
  "anon GET /api/auth => 299 /api/auth handleAuthRequest",
  "anon POST /api/devices/pair => 299 unmatched handleDeviceRequest",
  `anon GET / => 299 static ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest serveStatic`,
  "owner GET /api/access/tailscale/serve => 405 /api/access/tailscale/serve timeout(60)",
  "owner POST /api/access/tailscale/open => 409 /api/access/tailscale/open timeout(60) openTailscaleApp",
  "owner GET /api//session => 404 unmatched",
  "owner GET /api/bridge => 200 /api/bridge timeout(60) bridgeIdentity",
  "owner GET /api/bridge?discover=herdr => 200 /api/bridge timeout(60) bridgeIdentity discoverHerdrSessions",
  "owner GET /api/pc-links => 200 /api/pc-links timeout(60)",
  "owner POST /api/pc-links => 400 /api/pc-links timeout(60)",
  "owner GET /api/machines => 299 unmatched timeout(60) timeout(80) handleMachineRequest",
  "owner GET /api/machines/events => 299 unmatched timeout(60) timeout(0) handleMachineRequest",
  "owner POST /api/machines/relay/account/pair => 299 unmatched timeout(60) timeout(180) handleMachineRequest",
  "owner POST /api/machines/m1/runtime/move/install => 299 unmatched timeout(60) timeout(210) handleMachineRequest",
  "owner POST /api/machines/m1/workspace/create => 299 unmatched timeout(60) timeout(80) handleMachineRequest",
  "owner GET /api/machines/local/session => 500 /api/session timeout(60) core.clientSnapshot",
  "owner GET /api/machines/local/pane/snapshot => 404 unmatched timeout(60) handleAgentsRequest(/api/pane/snapshot) agentInstaller.handle(/api/pane/snapshot) handleAgentCatalogRequest(/api/pane/snapshot) handleIntegrationsRequest(/api/pane/snapshot) handleFileRequest(/api/pane/snapshot,/api/pane/snapshot) handleWorkspaceRequest(/api/pane/snapshot,/api/pane/snapshot) handlePluginRequest(/api/pane/snapshot,/api/pane/snapshot) handlePaneRequest(/api/pane/snapshot,/api/pane/snapshot) handleTasksRequest(/api/pane/snapshot,/api/pane/snapshot) handlePlanRequest(/api/pane/snapshot,/api/pane/snapshot) handleArtifactsRequest(/api/pane/snapshot,/api/pane/snapshot) handleBtwRequest(/api/pane/snapshot,/api/pane/snapshot) handleSideQuestionRequest(/api/pane/snapshot) handlePaneModelRequest(/api/pane/snapshot,/api/pane/snapshot)",
  "owner GET /api/machines/local/agents => 404 unmatched timeout(60) handleAgentsRequest(/api/agents) agentInstaller.handle(/api/agents) handleAgentCatalogRequest(/api/agents) handleIntegrationsRequest(/api/agents) handleFileRequest(/api/agents,/api/agents) handleWorkspaceRequest(/api/agents,/api/agents) handlePluginRequest(/api/agents,/api/agents) handlePaneRequest(/api/agents,/api/agents) handleTasksRequest(/api/agents,/api/agents) handlePlanRequest(/api/agents,/api/agents) handleArtifactsRequest(/api/agents,/api/agents) handleBtwRequest(/api/agents,/api/agents) handleSideQuestionRequest(/api/agents) handlePaneModelRequest(/api/agents,/api/agents)",
  "owner GET /api/machines/local/unknown => 400 unmatched timeout(60)",
  "owner GET /ws => 426 /ws upgrade",
  "owner GET /ws?machine_id=m1 => 503 /ws",
  "owner GET /ws/fap => 299 /ws/fap handleFapSocket",
  "owner GET /api/auth => 299 /api/auth timeout(60) handleAuthRequest",
  "owner DELETE /api/auth => 299 /api/auth timeout(60) handleAuthRequest",
  "owner GET /api/devices/pending => 299 unmatched timeout(60) handleDeviceRequest",
  "owner GET /api/devices/joins/seen => 299 unmatched timeout(60) handleJoinSeen",
  "owner GET /api/devices/tailnet-nodes => 299 unmatched timeout(60) handleTailnetNodeRequest",
  "owner GET /api/devices => 299 unmatched timeout(60) handleDeviceRequest",
  "owner POST /api/devices/pair => 299 unmatched timeout(60) handleDeviceRequest",
  "owner GET /api/updates => 299 unmatched timeout(60) handleUpdateRequest",
  "owner POST /api/updates/install => 299 unmatched timeout(60) handleUpdateRequest",
  "owner POST /api/herdr/update => 299 /api/herdr/update timeout(60) handleHerdrUpdateRequest",
  "owner GET /api/portal => 299 unmatched timeout(60) handlePortalRequest",
  "owner GET /api/portal/status => 299 unmatched timeout(60) handlePortalRequest",
  "owner GET /api/account/status => 299 unmatched timeout(60) handleAccountRequest",
  "owner POST /api/account/ssh-add => 299 unmatched timeout(60) handleAccountRequest",
  "owner GET /api/relay => 299 unmatched timeout(60) handleRelayRequest",
  "owner GET /api/relay/pairings => 299 unmatched timeout(60) handleRelayRequest",
  "owner POST /api/connection-diagnostics => 299 /api/connection-diagnostics timeout(60) clientConnectionLog.handle",
  "owner POST /api/telemetry => 299 /api/telemetry timeout(60) handleTelemetryRequest",
  "owner GET /api/preferences => 299 /api/preferences timeout(60) handlePreferencesRequest",
  "owner GET /api/seen => 299 /api/seen timeout(60) handleSeenRequest",
  "owner GET /api/system => 299 /api/system timeout(60) handleSystemRequest",
  "owner GET /api/fonts => 299 unmatched timeout(60) handleUserFontsRequest",
  "owner GET /api/fonts/a.woff2 => 299 unmatched timeout(60) handleUserFontsRequest",
  "owner GET /api/usage => 299 /api/usage timeout(60) handleUsageRequest",
  "owner GET /api/usage/peer => 405 /api/usage/peer timeout(60)",
  "owner POST /api/usage/peer => 403 /api/usage/peer timeout(60)",
  "owner GET /api/usage/accounts => 299 /api/usage/accounts timeout(60) usageAccounts.handle",
  "owner POST /api/usage/statusline => 299 /api/usage/statusline timeout(60) handleStatuslineRequest",
  "owner POST /api/usage/login => 299 /api/usage/login timeout(60) timeout(30) usageLogin.handle",
  "owner POST /api/usage/login/prompt => 299 /api/usage/login/prompt timeout(60) usageLogin.handlePrompt",
  "owner POST /api/usage/login/code => 299 /api/usage/login/code timeout(60) usageLogin.handlePrompt",
  "owner POST /api/usage/login/cancel => 299 /api/usage/login/cancel timeout(60) usageLogin.handlePrompt",
  "owner GET /api/cliproxy => 299 unmatched timeout(60) timeout(60) cliProxyRoutes.handle",
  "owner GET /api/cliproxy/status => 299 unmatched timeout(60) timeout(60) cliProxyRoutes.handle",
  "owner GET /api/voice => 299 unmatched timeout(60) timeout(180) handleVoiceRequest",
  "owner POST /api/voice/transcribe => 299 unmatched timeout(60) timeout(180) handleVoiceRequest",
  "owner GET /api/alerts/webhook => 299 unmatched timeout(60) handleAlertWebhookRequest",
  "owner POST /api/alerts/webhook/test => 299 unmatched timeout(60) handleAlertWebhookRequest",
  `owner GET /api/push => 404 unmatched timeout(60) handlePushRequest ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest`,
  `owner POST /api/push/subscribe => 404 unmatched timeout(60) handlePushRequest ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest`,
  "owner GET /api/health => 500 /api/health timeout(60) ping",
  "owner GET /api/health?scope=bridge => 200 /api/health timeout(60)",
  "owner GET /api/runtime => 400 /api/runtime timeout(60)",
  "owner POST /api/runtime => 403 /api/runtime timeout(60)",
  "owner GET /api/runtime/move/install => 400 /api/runtime/move/install timeout(60)",
  "owner POST /api/runtime/move/stop => 403 /api/runtime/move/stop timeout(60)",
  "owner POST /api/runtime/move/stop-all => 403 /api/runtime/move/stop-all timeout(60)",
  "owner GET /api/runtime/move => 409 /api/runtime/move timeout(60)",
  "owner GET /api/herdr-ui => 200 unmatched timeout(60) readHerdrUi",
  "owner POST /api/herdr-ui => 400 unmatched timeout(60)",
  "owner GET /api/access => 200 /api/access timeout(60) remoteAccess",
  "owner GET /api/session => 500 /api/session timeout(60) core.clientSnapshot",
  `owner GET /api/agents => 404 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest`,
  `owner POST /api/pane/prompt => 404 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest handlePromptRequest`,
  `owner GET /api/pane/background-agent => 299 unmatched timeout(60) ${ASKED} handleBackgroundAgentRequest`,
  `owner GET /api/sessions/history => 299 /api/sessions/history timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handleSessionHistoryRequest`,
  `owner POST /api/sessions/resume => 299 /api/sessions/resume timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handleSessionResumeRequest`,
  `owner GET /api/agents/models => 400 /api/agents/models timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest timeout(20)`,
  `owner GET /api/agents/models?agent= => 400 /api/agents/models timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest timeout(20)`,
  `owner GET /api/nothing-here => 404 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest`,
  `owner GET / => 299 static ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest serveStatic`,
  `owner GET /assets/app.js => 299 static ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest serveStatic`,
];

test("every path and method reaches the handler it reached before, in the same order, under the same route name", async () => {
  const rows: string[] = [];
  for (const [caller, method, path] of REQUESTS) rows.push(await row(caller, method, path));
  expect(rows).toEqual([...EXPECTED]);
});
