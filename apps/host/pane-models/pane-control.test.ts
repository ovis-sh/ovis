import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { PaneModelState } from "../../../packages/protocol/pane-model.ts";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import * as herdr from "../herdr/client.ts";
import * as codex from "../approvals/codex.ts";
import * as omoSocket from "../panes/omo-pane-socket.ts";
import * as omoControl from "../agents/omo/omo-control.ts";
import { handlePaneModelRequest } from "../panes/pane-model.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { paneControl, terminalModelReason } from "./pane-control.ts";

const restores: (() => void)[] = [];
afterEach(() => { for (const restore of restores.splice(0)) restore(); });
function spy<T extends object, K extends keyof T & string>(module: T, name: K, impl: T[K]): void {
  const mocked = spyOn(module as Record<K, (...args: never[]) => unknown>, name).mockImplementation(impl as (...args: never[]) => unknown);
  restores.push(() => mocked.mockRestore());
}

let paneSeq = 0;
/** A pane id no other test touched: the ledger and the typing leases are the process's own. */
const freshPane = (): string => `w9:p${++paneSeq}-${crypto.randomUUID().slice(0, 8)}`;

type PaneSeen = { agent: string; agent_session?: unknown };
const showing = (thread: string): PaneSeen => ({ agent: "codex", agent_session: { agent: "codex", kind: "id", value: thread, source: "herdr:codex" } });

/** herdr's answer for each pane, which a test changes as the pane changes. */
function panes(initial: Record<string, PaneSeen>) {
  const now = new Map(Object.entries(initial));
  spy(herdr, "paneGet", (async (paneId: string) => {
    const pane = now.get(paneId);
    if (!pane) throw new herdr.HerdrError("pane_not_found", "no such pane");
    return { pane_id: paneId, terminal_id: `t-${paneId}`, agent_status: "idle", ...pane } as HerdrPane;
  }) as typeof herdr.paneGet);
  return { set: (paneId: string, pane: PaneSeen) => now.set(paneId, pane) };
}

const STATE: PaneModelState = {
  via: "codex", models: [{ id: "m1", label: "M1" }, { id: "m2", label: "M2" }], efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }],
  current: { model: "m1", effort: "low" },
};

/** The Codex server Ovis started in the pane, as the model control asks it: which thread it names, and each change it got. */
function codexServed(thread: { id: string }) {
  const changes: { threadId: string; change: unknown }[] = [];
  let answer: "applied" | "refused" | "unknown" = "applied";
  spy(codex, "servedStatus", ((paneId: string) => ({ paneId, threadId: thread.id }) as unknown as ReturnType<typeof codex.servedStatus>) as typeof codex.servedStatus);
  spy(codex, "servedModels", (async () => STATE) as typeof codex.servedModels);
  spy(codex, "servedModelChange", (async (_paneId: string, threadId: string, change: unknown, mayWrite?: () => boolean) => {
    // the request goes only where the gate lets it, right before its bytes (Connection.changeSettings)
    if (mayWrite?.() === false) return "unsent";
    changes.push({ threadId, change });
    return answer;
  }) as typeof codex.servedModelChange);
  return { changes, answer: (next: typeof answer) => { answer = next; } };
}

const route = (paneId: string, body?: Record<string, unknown>, readOnly = false) => {
  const url = new URL(`http://x/api/pane/model${body ? "" : `?pane_id=${encodeURIComponent(paneId)}`}`);
  const request = new Request(url, body ? { method: "POST", body: JSON.stringify({ pane_id: paneId, ...body }), headers: { "content-type": "application/json" } } : {});
  return handlePaneModelRequest(request, url, url.pathname, { control: (id) => paneControl(id), readOnly, inTerminal: terminalModelReason });
};

const json = async (response: Response | null) => ({ status: response!.status, body: await response!.json() as Record<string, unknown> });

/** A connection holding pane `paneId`'s typing lease: `revoked` settles when the gate asks it back, `ack` gives it. */
function leaseHeld(paneId: string, connection = `c-${crypto.randomUUID()}`) {
  const told: LeaseServerFrame[] = [];
  const revoked = Promise.withResolvers<void>();
  typingLeases.request(paneId, connection, (frame) => { told.push(frame); if (frame.type === "lease-revoke") revoked.resolve(); });
  const grant = told.at(-1);
  if (grant?.type !== "lease-grant") throw new Error(`not granted: ${JSON.stringify(grant)}`);
  restores.push(() => typingLeases.release(paneId, connection, grant.seq));
  return { revoked: revoked.promise, ack: () => typingLeases.ack(paneId, connection, grant.seq) };
}

describe("a pane's model controls, as each agent offers them (today's paths, kept)", () => {
  it("asks and tells a Codex on the server Ovis started for it as data, on the thread the pane shows", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const served = codexServed({ id: "t1" });
    expect(await json(await route(paneId))).toEqual({ status: 200, body: STATE as unknown as Record<string, unknown> });
    const changed = await json(await route(paneId, { effort: "high" }));
    expect(changed.status).toBe(200);
    expect(served.changes).toEqual([{ threadId: "t1", change: { effort: "high" } }]);
  });

  it("names Codex's refusal, a change that may not have reached it, and refuses a choice it does not offer", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const served = codexServed({ id: "t1" });
    served.answer("refused");
    expect(await json(await route(paneId, { model: "m2" }))).toEqual({ status: 409, body: { error: { code: "model_change_failed", message: "Codex refused the change" } } });
    served.answer("unknown");
    expect(await json(await route(paneId, { model: "m2" }))).toEqual({ status: 409, body: { error: { code: "model_change_failed", message: "Codex did not answer the change; check its terminal" } } });
    expect((await route(paneId, { model: "nope" }))!.status).toBe(400);
    expect(served.changes).toHaveLength(2);
  });

  it("offers nothing for a Codex pane herdr says shows another conversation", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("t2") });
    codexServed({ id: "t1" });
    expect((await route(paneId))!.status).toBe(404);
  });

  it("leaves Claude Code's model to its terminal where Ovis cannot type safely, and an agent with no controls to none", async () => {
    const claude = freshPane(), hermes = freshPane();
    panes({ [claude]: { agent: "claude" }, [hermes]: { agent: "hermes" } });
    expect(await paneControl(claude)).toBeNull();
    expect(await json(await route(claude))).toEqual({ status: 404, body: { error: { code: "model_in_terminal", message: "Ovis types /model for Claude Code only on herdr-core: pick one in its terminal" } } });
    expect(await paneControl(hermes)).toBeNull();
    expect((await json(await route(hermes))).body).toEqual({ error: { code: "no_model_control", message: "This pane's agent takes no model change from here" } });
  });

  it("asks and tells an OmO through its terminal's control socket", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "omo" } });
    spy(omoSocket, "omoPaneSocket", (async () => "/run/omo.sock") as typeof omoSocket.omoPaneSocket);
    const sent: Record<string, unknown>[] = [];
    spy(omoControl, "omoControlCall", (async (_socket: string, request: Record<string, unknown>, mayWrite?: () => boolean) => {
      if (request["type"] === "get_available_models") return { success: true, data: { models: [{ provider: "p", id: "a", supportedThinkingLevels: ["off", "low", "high"] }, { provider: "p", id: "b" }] } };
      if (request["type"] === "get_state") return { success: true, data: { model: { provider: "p", id: "a" }, thinkingLevel: "low" } };
      if (mayWrite?.() === false) return "unsent";
      sent.push(request);
      return { success: true };
    }) as typeof omoControl.omoControlCall);
    expect((await json(await route(paneId))).body).toMatchObject({ via: "omo", current: { model: "p/a", effort: "low" } });
    expect((await route(paneId, { model: "p/b" }))!.status).toBe(200);
    expect(sent).toEqual([{ type: "set_model", provider: "p", modelId: "b" }]);
  });

  it("refuses a change from a device that may only watch, sending nothing", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const served = codexServed({ id: "t1" });
    expect((await route(paneId, { effort: "high" }, true))!.status).toBe(403);
    expect(served.changes).toEqual([]);
  });
});

describe("a model change at the pane's write gate", () => {
  it("waits while another connection holds the pane's typing lease, and goes once its holder acks", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const served = codexServed({ id: "t1" });
    const lease = leaseHeld(paneId);
    // the change's own read goes first, unheld: a read writes nothing
    const read = await route(paneId);
    expect(read!.status).toBe(200);
    const changing = route(paneId, { effort: "high" });
    // the holder is asked to give the pane back before anything goes
    await lease.revoked;
    expect(Bun.peek.status(changing)).toBe("pending");
    expect(served.changes).toEqual([]);
    lease.ack();
    expect((await changing)!.status).toBe(200);
    expect(served.changes).toEqual([{ threadId: "t1", change: { effort: "high" } }]);
  });

  it("is told to the input ledger once, when the request goes, a refusal after it included; nothing when it never went", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const served = codexServed({ id: "t1" });
    const before = inputLedger.mark(paneId);
    expect((await route(paneId, { effort: "high" }))!.status).toBe(200);
    expect(inputLedger.mark(paneId)).toBe(before + 1);
    // Codex answered no to this very request: it went, so it stays recorded, and nothing is typed instead
    served.answer("refused");
    expect((await route(paneId, { effort: "low" }))!.status).toBe(409);
    expect(inputLedger.mark(paneId)).toBe(before + 2);
  });

  it("sends nothing to a thread the pane came to show after its choices were read, and records nothing", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: { agent: "codex" } });
    const thread = { id: "t1" };
    const served = codexServed(thread);
    const control = (await paneControl(paneId))!;
    expect(await control.read()).toEqual(STATE);
    // the person resumes another conversation in the same TUI: herdr and the server name it from now on
    thread.id = "t2";
    herdrPanes.set(paneId, showing("t2"));
    const before = inputLedger.mark(paneId);
    await expect(control.change({ model: "m2" })).rejects.toThrow("Codex shows another conversation in this pane now; change the model in its terminal");
    expect(served.changes).toEqual([]);
    expect(inputLedger.mark(paneId)).toBe(before);
  });
});
