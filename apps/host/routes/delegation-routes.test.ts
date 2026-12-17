import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { DELEGATE_PATH, DELEGATION_CANCEL_PATH, SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { createHttpTransport, createNativeClient, type OvisTransport } from "../../../packages/sdk/core.ts";
import { DelegationBook, type SendResult } from "../core/delegations.ts";
import * as herdr from "../herdr/client.ts";
import { forwardMachineRequest } from "../services/machines/machine-proxy.ts";
import { forwardKind, machineRoute } from "../services/machines/machine-routing.ts";
import { delegationRoutes } from "./delegation-routes.ts";
import { NO_ROUTE } from "./route-request.ts";

afterEach(() => mock.restore());

type Pane = { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent: string | null; agent_status: string; agent_session: unknown };

/** A host's routes over a stub core: a roster it reads, a book whose sends are recorded, and an agent launcher. */
function host() {
  const state = { thread: "first", launches: 0, launchAs: "codex", launchStatus: "idle" };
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
    ["S", { pane_id: "S", workspace_id: "w", tab_id: "t", terminal_id: "term-S", agent: null, agent_status: "idle", agent_session: null }],
  ]);
  const snapshot = () => ({ herdr_lifetime: "runtime", workspaces: [{ workspace_id: "w" }], tabs: [{ tab_id: "t", workspace_id: "w" }], agents: [],
    panes: [...panes.values()].map((pane) => pane.agent === "codex" ? { ...pane, agent_session: { ...(pane.agent_session as object), value: state.thread, selection: state.thread } } : pane) });
  spyOn(herdr, "paneProcessInfo").mockImplementation(async (id) => ({ pane_id: id, shell_pid: 41000,
    foreground_processes: [{ pid: 41001, name: panes.get(id)?.agent ?? "bash", argv: [panes.get(id)?.agent ?? "bash"] }] }) as never);
  const book = new DelegationBook({
    waiting: () => false, typed: () => 0,
    send: (order) => {
      const done = Promise.withResolvers<SendResult>();
      sends.push({ id: order.id, paneId: order.paneId, binding: order.binding, end: done.resolve });
      arrived.resolve();
      arrived = Promise.withResolvers<void>();
      return { abort: () => done.resolve({ refused: { code: "read_only", message: "aborted" } }), done: done.promise };
    },
    interrupt: async () => false, occupant: async () => true, lifetime: () => () => true,
    publish: () => {}, now: () => Date.now(), newId: () => crypto.randomUUID(), schedule: () => () => {},
  });
  const agents = {
    open: async (_target: unknown, agent: { kind: string }) => {
      state.launches++;
      const id = `N${state.launches}`;
      panes.set(id, { ...codexPane(id), agent: null, agent_status: "unknown", agent_session: null });
      // the launched agent comes up a moment later, as the one asked for or as `launchAs` (another program took the pane)
      queueMicrotask(() => {
        panes.set(id, state.launchAs === "codex" ? { ...codexPane(id), agent_status: state.launchStatus }
          : { ...codexPane(id), agent: state.launchAs, agent_session: null, agent_status: state.launchStatus });
        book.observe({ type: "pane-status", pane_id: id, agent_status: state.launchStatus as "idle" });
      });
      return { workspace_id: "w", pane_id: id, agent_started: agent.kind.length > 0 };
    },
  };
  const core = { delegations: book, passiveSnapshot: async () => snapshot(), agents, broadcastAll: () => {} };
  const ask = async (path: string, body?: unknown, who: "sdk" | "page" = "sdk") => {
    const url = new URL(`http://host${path}`);
    const headers: Record<string, string> = { "content-type": "application/json", ...(who === "sdk" ? { [SDK_CLIENT_HEADER]: "sdk" } : { origin: "http://host" }) };
    const request = new Request(url, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
    const answer = await delegationRoutes({ url, pathname: url.pathname, request, ctx: { services: { core }, peer: { kind: "direct" }, timeout() {} } } as never);
    if (answer === NO_ROUTE) return { status: 0, code: "no_route", json: null as Record<string, unknown> | null };
    const response = answer as Response;
    const json = await response.json() as Record<string, unknown>;
    return { status: response.status, code: (json["error"] as { code?: string } | undefined)?.code, json };
  };
  const binding = (paneId: string) => sessionBinding(snapshot().panes.find((pane) => pane.pane_id === paneId) as never, "runtime")!;
  return { state, sends, book, ask, binding, panes, sendArrived };
}

describe("delegation routes", () => {
  it("pins the target on the host, sends once, and answers a retry under the key with that task even after the conversation changed", async () => {
    const { ask, sends, state, binding, sendArrived } = host();
    const pinned = binding("B");
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    expect(sends.map((send) => [send.paneId, send.binding])).toEqual([["B", pinned]]);
    // the first answer is lost; the conversation switches; the delegator asks again under the same key
    state.thread = "second";
    const retry = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    sends[0]!.end({ sent: true });
    const [made, again] = await Promise.all([first, retry]);
    expect(made.status).toBe(201);
    expect(again).toMatchObject({ status: 200, json: { replayed: true } });
    expect((again.json!["delegation"] as { id: string }).id).toBe((made.json!["delegation"] as { id: string }).id);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.binding).toBe(pinned);
  });

  it("refuses a caller's stale selection and a pane with no bound send (agy, a shell) before anything is recorded or sent", async () => {
    const { ask, sends, book, binding, state } = host();
    const chosen = binding("B");
    state.thread = "second";
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", target: chosen, message: "review", key: "k1" })).toMatchObject({ status: 409, code: "pending_target_changed" });
    expect(await ask(DELEGATE_PATH, { from: "A", to: "G", message: "review", key: "k2" })).toMatchObject({ status: 409, code: "delegation_target_required" });
    expect(await ask(DELEGATE_PATH, { from: "A", to: "S", message: "review", key: "k3" })).toMatchObject({ status: 409, code: "delegation_target_required" });
    expect(await ask(DELEGATE_PATH, { from: "A", to: "Z", message: "review", key: "k4" })).toMatchObject({ status: 404, code: "pane_not_found" });
    expect(sends).toEqual([]);
    expect(book.list()).toEqual([]);
  });

  it("opens an agent, waits for that launch's own conversation, and gives a retry of the key that task without launching again", async () => {
    const { ask, sends, state, sendArrived } = host();
    const sending = sendArrived();
    const opened = ask(DELEGATE_PATH, { from: "A", open: { agent: "codex", workspace_id: "w" }, message: "review", key: "k1", wait_ms: 2_000 });
    await sending;
    expect(sends[0]!.paneId).toBe("N1");
    // asked again while the first is on its way: it is answered with that task once its send ended, launching nothing
    const during = ask(DELEGATE_PATH, { from: "A", open: { agent: "codex", workspace_id: "w" }, message: "review", key: "k1" });
    sends[0]!.end({ sent: true });
    expect((await opened).status).toBe(201);
    expect(await during).toMatchObject({ status: 200, json: { replayed: true } });
    expect(await ask(DELEGATE_PATH, { from: "A", open: { agent: "codex", workspace_id: "w" }, message: "review", key: "k1" })).toMatchObject({ status: 200, json: { replayed: true } });
    expect(state.launches).toBe(1);
    expect(sends).toHaveLength(1);
  });

  it("never gives the task to another program that took the opened pane, nor to a launch that never came up in time", async () => {
    const { ask, sends, state } = host();
    state.launchAs = "claude";
    expect(await ask(DELEGATE_PATH, { from: "A", open: { agent: "codex", workspace_id: "w" }, message: "review", key: "k1", wait_ms: 200 }))
      .toMatchObject({ status: 409, code: "delegation_launch_failed", json: { pane_id: "N1" } });
    state.launchAs = "codex";
    state.launchStatus = "working";
    expect(await ask(DELEGATE_PATH, { from: "A", open: { agent: "codex", workspace_id: "w" }, message: "review", key: "k2", wait_ms: 200 }))
      .toMatchObject({ status: 409, code: "delegation_launch_failed" });
    expect(sends).toEqual([]);
  });

  it("leaves a delegated task's approvals with its person: an SDK call's answer, text or keys there are refused, a page's are not", async () => {
    const { ask, book } = host();
    expect(await ask("/api/pane/keys", { pane_id: "B", keys: ["enter"] })).toMatchObject({ code: "no_route" });
    book.delegate("A", "B", "review", "k1", ["to", "B", "review"], { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null });
    for (const [path, body] of [
      ["/api/pane/prompt/answer", { pane_id: "B", prompt_id: "card-1", option_index: 0 }],
      ["/api/pane/input", { pane_id: "B", text: "1\r" }],
      ["/api/pane/keys", { pane_id: "B", keys: ["enter"] }],
    ] as const) {
      expect(await ask(path, body)).toMatchObject({ status: 403, code: "delegation_approval" });
      expect(await ask(path, body, "page")).toMatchObject({ code: "no_route" });
    }
    expect(await ask("/api/pane/keys", { pane_id: "A", keys: ["enter"] })).toMatchObject({ code: "no_route" });
  });

  it("lets the delegator or a person cancel a task, and no other pane", async () => {
    const { ask, book } = host();
    const { delegation } = book.delegate("A", "B", "review", "k1", ["to", "B", "review"], { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null });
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
