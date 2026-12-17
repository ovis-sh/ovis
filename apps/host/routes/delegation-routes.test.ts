import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATIONS_PATH, SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { createHttpTransport, createNativeClient, type OvisTransport } from "../../../packages/sdk/core.ts";
import * as delivery from "../core/delegation-send.ts";
import { DelegationBook, type SendResult } from "../core/delegations.ts";
import * as collector from "../herdr-host/collector.ts";
import * as herdr from "../herdr/client.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { forwardMachineRequest } from "../services/machines/machine-proxy.ts";
import { forwardKind, machineRoute } from "../services/machines/machine-routing.ts";
import { delegationRoutes } from "./delegation-routes.ts";
import { handleRequest } from "./dispatch.ts";
import { NO_ROUTE } from "./route-request.ts";

afterEach(() => mock.restore());

type Pane = { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent: string | null; agent_status: string; agent_session: unknown };

/** A host's routes over a stub core: a roster it reads, and a book whose sends are recorded. */
function host() {
  const state = { thread: "first" };
  const sends: { id: string; paneId: string; binding: string; end: (result: SendResult) => void }[] = [];
  let arrived = Promise.withResolvers<void>();
  /** settles once the book handed its port a send */
  const sendArrived = () => arrived.promise;
  const codexPane = (pane_id: string, terminal = `term-${pane_id}`): Pane => ({ pane_id, workspace_id: "w", tab_id: "t", terminal_id: terminal, agent: "codex", agent_status: "idle",
    agent_session: { agent: "codex", kind: "id", value: state.thread, selection: state.thread, source: "ovis:codex" } });
  const panes = new Map<string, Pane>([
    ["A", { ...codexPane("A"), agent: "claude", agent_session: null }],
    ["B", codexPane("B")],
    ["G", { pane_id: "G", workspace_id: "w", tab_id: "t", terminal_id: "term-G", agent: "agy", agent_status: "idle", agent_session: { agent: "agy", kind: "id", source: "herdr:agy", value: "s1" } }],
    ["O", { pane_id: "O", workspace_id: "w", tab_id: "t", terminal_id: "term-O", agent: "opencode", agent_status: "idle", agent_session: { agent: "opencode", kind: "id", source: "herdr:opencode", value: "ses_A" } }],
    ["S", { pane_id: "S", workspace_id: "w", tab_id: "t", terminal_id: "term-S", agent: null, agent_status: "idle", agent_session: null }],
  ]);
  const snapshot = () => ({ herdr_lifetime: "runtime", workspaces: [{ workspace_id: "w" }], tabs: [{ tab_id: "t", workspace_id: "w" }], agents: [],
    panes: [...panes.values()].map((pane) => pane.agent === "codex" ? { ...pane, agent_session: { ...(pane.agent_session as object), value: state.thread, selection: state.thread } } : pane) });
  spyOn(herdr, "paneProcessInfo").mockImplementation(async (id) => ({ pane_id: id, shell_pid: 41000,
    foreground_processes: [{ pid: 41001, name: panes.get(id)?.agent ?? "bash", argv: [panes.get(id)?.agent ?? "bash"] }] }) as never);
  const book = new DelegationBook({
    waiting: () => false,
    send: (order) => {
      const done = Promise.withResolvers<SendResult>();
      sends.push({ id: order.id, paneId: order.paneId, binding: order.binding, end: done.resolve });
      arrived.resolve();
      arrived = Promise.withResolvers<void>();
      return { abort: () => done.resolve({ refused: { code: "read_only", message: "aborted" } }), done: done.promise };
    },
    publish: () => {}, now: () => Date.now(), newId: () => crypto.randomUUID(), schedule: () => () => {},
  });
  const core = { delegations: book, passiveSnapshot: async () => snapshot() };
  const ask = async (path: string, body?: unknown, who: "sdk" | "mcp:claude-code" | "page" = "sdk") => {
    const url = new URL(`http://host${path}`);
    const headers: Record<string, string> = { "content-type": "application/json", ...(who === "page" ? { origin: "http://host" } : { [SDK_CLIENT_HEADER]: who }) };
    const request = new Request(url, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
    const answer = await delegationRoutes({ url, pathname: url.pathname, request, ctx: { services: { core }, peer: { kind: "direct" }, timeout() {} } } as never);
    if (answer === NO_ROUTE) return { status: 0, code: "no_route", json: null as Record<string, unknown> | null };
    const response = answer as Response;
    const json = await response.json() as Record<string, unknown>;
    return { status: response.status, code: (json["error"] as { code?: string } | undefined)?.code, json };
  };
  const binding = (paneId: string) => sessionBinding(snapshot().panes.find((pane) => pane.pane_id === paneId) as never, "runtime")!;
  return { state, sends, book, core, ask, binding, panes, sendArrived };
}

const idOf = (answer: { json: Record<string, unknown> | null }) => (answer.json!["delegation"] as { id: string }).id;

describe("delegation routes", () => {
  it("pins the target on the host, sends once, and answers a retry under the key with that task even after the conversation changed", async () => {
    const { ask, sends, state, binding, sendArrived } = host();
    const pinned = binding("B");
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    // the first answer is lost; the conversation switches; the delegator asks again under the same key
    state.thread = "second";
    const retry = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    sends[0]!.end({ sent: true });
    const [made, again] = await Promise.all([first, retry]);
    expect(made.status).toBe(201);
    expect(again).toMatchObject({ status: 200, json: { replayed: true } });
    expect(idOf(again)).toBe(idOf(made));
    expect(sends.map((send) => send.binding)).toEqual([pinned]);
  });

  it("answers a delegator herdr moved, retrying from its new pane ID, with the task its terminal made", async () => {
    const { ask, sends, book, panes, sendArrived } = host();
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    sends[0]!.end({ sent: true });
    const made = await first;
    panes.set("A2", { ...panes.get("A")!, pane_id: "A2" });
    panes.delete("A");
    book.observe({ type: "pane-moved", from: "A", to: "A2" });
    const again = await ask(DELEGATE_PATH, { from: "A2", to: "B", message: "review", key: "k1" });
    expect(again).toMatchObject({ status: 200, json: { replayed: true } });
    expect(idOf(again)).toBe(idOf(made));
    expect(sends).toHaveLength(1);
  });

  it("refuses the same key for the same task with another chosen conversation", async () => {
    const { ask, sends, state, binding, sendArrived } = host();
    const first = binding("B");
    const sending = sendArrived();
    const made = ask(DELEGATE_PATH, { from: "A", to: "B", target: first, message: "review", key: "k1" });
    await sending;
    sends[0]!.end({ sent: true });
    await made;
    state.thread = "second";
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", target: binding("B"), message: "review", key: "k1" })).toMatchObject({ status: 409, code: "delegation_key_reused" });
    expect(sends).toHaveLength(1);
  });

  it("refuses a task whose delegating pane moved while the host pinned its target, sending nothing", async () => {
    const { ask, sends, book, core, panes } = host();
    const read = core.passiveSnapshot;
    core.passiveSnapshot = async () => {
      const snapshot = await read();
      // herdr moves the delegator right after the host read the panes
      panes.set("A2", { ...panes.get("A")!, pane_id: "A2" });
      panes.delete("A");
      book.observe({ type: "pane-moved", from: "A", to: "A2" });
      core.passiveSnapshot = read;
      return snapshot;
    };
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" })).toMatchObject({ status: 409, code: "delegation_moved" });
    expect(sends).toEqual([]);
    // the way back is open: nothing was recorded for the old ID
    expect(book.list()).toEqual([]);
  });

  it("refuses a caller's stale selection and a pane whose plain text binds to no conversation (agy, OpenCode, a shell)", async () => {
    const { ask, sends, book, binding, state } = host();
    const chosen = binding("B");
    state.thread = "second";
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", target: chosen, message: "review", key: "k1" })).toMatchObject({ status: 409, code: "pending_target_changed" });
    for (const [to, key] of [["G", "k2"], ["O", "k3"], ["S", "k4"]] as const) {
      expect(await ask(DELEGATE_PATH, { from: "A", to, message: "review", key })).toMatchObject({ status: 409, code: "delegation_target_required" });
    }
    expect(await ask(DELEGATE_PATH, { from: "A", to: "Z", message: "review", key: "k5" })).toMatchObject({ status: 404, code: "pane_not_found" });
    expect(sends).toEqual([]);
    expect(book.list()).toEqual([]);
  });

  it("leaves a delegated task's approvals with its person: an SDK call's answer, text or keys there are refused, a page's are not", async () => {
    const { ask, book } = host();
    expect(await ask("/api/pane/keys", { pane_id: "B", keys: ["enter"] })).toMatchObject({ code: "no_route" });
    book.delegate({ pane: "A", terminal: "term-A" }, "B", "review", "k1", null, { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null }, book.mark());
    for (const [path, body] of [
      ["/api/pane/prompt/answer", { pane_id: "B", prompt_id: "card-1", option_index: 0 }],
      ["/api/pane/input", { pane_id: "B", text: "1\r" }],
      ["/api/pane/keys", { pane_id: "B", keys: ["enter"] }],
    ] as const) {
      expect(await ask(path, body)).toMatchObject({ status: 403, code: "delegation_approval" });
      // `ovis mcp` names its caller: any name is an SDK caller's
      expect(await ask(path, body, "mcp:claude-code")).toMatchObject({ status: 403, code: "delegation_approval" });
      expect(await ask(path, body, "page")).toMatchObject({ code: "no_route" });
    }
    expect(await ask("/api/pane/keys", { pane_id: "A", keys: ["enter"] })).toMatchObject({ code: "no_route" });
  });

  it("lets the delegator or a person cancel a task, and no other pane", async () => {
    const { ask, book } = host();
    const { delegation } = book.delegate({ pane: "A", terminal: "term-A" }, "B", "review", "k1", null, { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null }, book.mark());
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id })).toMatchObject({ status: 403, code: "delegation_not_delegator" });
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id, by: "S" })).toMatchObject({ status: 403, code: "delegation_not_delegator" });
    expect(book.get(delegation.id)?.state).toBe("sent");
    // a page names no pane: a person may cancel any task; the send on its way stops there
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id }, "page")).toMatchObject({ status: 200, json: { delegation: { state: "cancelled" } } });
  });
});

describe("delegations on another PC", () => {
  it("sends a machine-scoped client's reads, tasks and cancels to that PC, which the router forwards", async () => {
    const paths: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) { paths.push(path); return Response.json(path.includes("cancel") || path.includes("create") ? { delegation: { id: "d" } } : { delegations: [] }); },
      openSocket() { throw new Error("no socket"); },
    };
    const worker = createNativeClient({ transport }, "worker");
    await worker.sessions.delegations({ paneId: "B" });
    await worker.sessions.delegate({ from: "A", to: "B", message: "review", key: "k1" });
    await worker.sessions.cancelDelegation("d", { by: "A" });
    expect(paths).toEqual(["/api/machines/worker/delegations?pane_id=B", "/api/machines/worker/delegations/create", "/api/machines/worker/delegations/cancel"]);
    for (const path of ["delegations/create", "delegations/cancel"]) {
      expect(forwardKind(machineRoute(`/api/machines/worker/${path}`), "POST", { ownWindowDrives: () => false }, false, false)).not.toBeNull();
    }
    expect(forwardKind(machineRoute("/api/machines/worker/delegations"), "GET", { ownWindowDrives: () => false }, false, false)).not.toBeNull();
  });

  it("keeps an SDK caller an SDK caller through another PC's proxy, so the approval gate holds there too", async () => {
    const forwarded: (string | null)[] = [];
    const machine = { endpoint: () => ({ url: "https://worker.invalid", token: "fake" }), trackTerminal: () => () => {} };
    spyOn(globalThis, "fetch").mockImplementation((async (_url: RequestInfo | URL, init?: RequestInit) => {
      forwarded.push(new Headers(init?.headers).get(SDK_CLIENT_HEADER));
      return Response.json({});
    }) as typeof fetch);
    const transport = createHttpTransport({ url: "https://worker.invalid", fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return forwardMachineRequest(machine as never, { request, url: new URL(request.url), path: "pane/keys", kind: "api", id: "worker", readOnly: false, owner: true, herdrSidebar: undefined });
    }) as typeof fetch });
    await transport.fetch("/api/machines/worker/pane/keys", { method: "POST", body: JSON.stringify({ pane_id: "B", keys: ["enter"] }) });
    expect(forwarded).toEqual(["sdk"]);
  });
});

const quietCollector = () => spyOn(collector, "startStatusCollector").mockImplementation(() =>
  ({ ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), refresh() {}, trackPane() {}, stop() {} }) as never);

describe("delegations through the real host", () => {
  it("serves the delegation routes to the bridge of the PC that forwards them", () => {
    quietCollector();
    return withTempDir("delegation-bridge-", (dir) => withEnv({ HOME: dir, HERDR_SOCKET: `${dir}/missing.sock` }, async () => {
      const bridgeToken = crypto.randomUUID();
      await withTestServer({ token: crypto.randomUUID(), bridgeToken, machines: false, tailscaleOwner: null, sidecar: false, registerBridge: false }, async (server) => {
        const ctx = { ...server.context, peer: { kind: "channel" }, timeout() {} };
        const statuses: (number | undefined)[] = [];
        for (const path of [DELEGATIONS_PATH, DELEGATE_PATH, DELEGATION_CANCEL_PATH]) {
          const post = path !== DELEGATIONS_PATH;
          const request = new Request(`http://127.0.0.1${path}`, { headers: { host: "127.0.0.1", authorization: `Bearer ${bridgeToken}`, [SDK_CLIENT_HEADER]: "sdk", "content-type": "application/json" },
            ...(post ? { method: "POST", body: "{}" } : {}) });
          statuses.push((await handleRequest(request, ctx as never))?.status);
        }
        // answered by the routes (an empty body is a bad request), never refused as unauthorized
        expect(statuses).toEqual([200, 400, 400]);
      });
    }));
  });

  it("refuses an SDK socket's Chat submit and keys into a pane running a delegated task, and a page's not", () => {
    quietCollector();
    // the task's own send stays on its way: the pane runs a delegated task meanwhile
    spyOn(delivery, "sendDelegatedTask").mockImplementation(() => ({ abort() {}, done: new Promise(() => {}) }));
    return withTempDir("delegation-ws-", (dir) => withEnv({ HOME: dir, HERDR_SOCKET: `${dir}/missing.sock` }, async () => {
      const token = crypto.randomUUID();
      await withTestServer({ token, machines: false, tailscaleOwner: null, sidecar: false, registerBridge: false }, async (server) => {
        const book = server.context.services.core.delegations;
        book.delegate({ pane: "A", terminal: "term-A" }, "B", "review", "k1", null, { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null }, book.mark());
        const answers = async (sdk: boolean) => {
          const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers: {
            authorization: `Bearer ${token}`, origin: `http://127.0.0.1:${server.port}`, ...(sdk ? { [SDK_CLIENT_HEADER]: "sdk" } : {}) } } as never);
          const seen: Record<string, unknown>[] = [];
          const got = (match: (frame: Record<string, unknown>) => boolean) => new Promise<Record<string, unknown>>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`no frame; saw ${JSON.stringify(seen.map((frame) => frame["type"]))}`)), 10_000);
            const look = () => { const found = seen.find(match); if (found) { clearTimeout(timer); resolve(found); return true; } return false; };
            if (look()) return;
            socket.addEventListener("message", () => { look(); });
          });
          socket.addEventListener("message", (event) => { seen.push(JSON.parse(String(event.data)) as Record<string, unknown>); });
          await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
          await got((frame) => frame["type"] === "features");
          socket.send(JSON.stringify({ type: "submit", id: 7, pane_id: "B", text: "other", payload: "other", delivery: "immediate" }));
          const submit = await got((frame) => frame["type"] === "submit-result" && frame["id"] === 7);
          socket.send(JSON.stringify({ type: "keys", pane_id: "B", keys: ["enter"] }));
          const keys = sdk ? await got((frame) => frame["type"] === "error" && frame["code"] === "delegation_approval") : undefined;
          socket.close();
          return { submit, keys };
        };
        const agent = await answers(true);
        expect(agent.submit).toMatchObject({ ok: false, code: "delegation_approval" });
        expect(agent.keys).toMatchObject({ code: "delegation_approval", pane_id: "B" });
        const page = await answers(false);
        expect(page.submit["code"]).not.toBe("delegation_approval");
      });
    }));
  });
});
