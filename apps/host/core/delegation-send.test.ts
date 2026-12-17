import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { join } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { inputController } from "../terminal/input-ledger.ts";
import type { Client } from "./connections.ts";
import { sendDelegatedTask, type ConnectionHooks } from "./delegation-send.ts";

afterEach(() => mock.restore());

/** Socket handlers that answer as the core does, by script: what the connection was sent and told is recorded. */
function core(answer: (frame: Record<string, unknown>, tell: (message: unknown) => void, observing: boolean) => void) {
  const frames: Record<string, unknown>[] = [];
  let observing = false;
  let client: Client | undefined;
  const tell = (message: unknown) => { client?.send(JSON.stringify(message)); };
  const hooks: ConnectionHooks = {
    open: (opened) => { client = opened; tell({ type: "features", features: ["submit", "input-ready", "agent-only", "session-target", "task-receipts"] }); },
    message: (_client, raw) => { const frame = JSON.parse(raw) as Record<string, unknown>; frames.push(frame); answer(frame, tell, observing); },
    close: () => { frames.push({ type: "closed" }); },
    observe: () => { observing = true; },
  };
  return { hooks, frames, connection: () => client! };
}

const order = { id: "00000000-0000-4000-8000-000000000001", paneId: "B", text: "review\r\n", binding: "binding-B" };
const ready = (frame: Record<string, unknown>, tell: (message: unknown) => void) => {
  if (frame["type"] === "attach") tell({ type: "input-ready", pane_id: "B" });
};

describe("a delegated task's send", () => {
  it("is one immediate agent-only submit to the pinned conversation, under the task id, on a connection with that task's receipts", async () => {
    const { hooks, frames, connection } = core((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: true, typed_now: true });
    });
    expect(await sendDelegatedTask(hooks, order).done).toEqual({ sent: true });
    expect(frames.map((frame) => frame["type"])).toEqual(["attach", "submit", "closed"]);
    expect(frames[1]).toMatchObject({ pane_id: "B", text: "review", agent_only: true, delivery: "immediate", expected_target: "binding-B", command_key: order.id });
    expect(connection().data).toMatchObject({ managedReceipts: true, commandBrowser: order.id, readOnly: false });
  });

  it("follows a submit the agent queued behind its turn until that row went", async () => {
    const { hooks } = core((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] !== "submit") return;
      tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: true, pending: { id: "row-1", state: "queued" } });
      queueMicrotask(() => tell({ type: "pending-messages", pane_id: "B", messages: [], removed: [{ id: "row-1", outcome: "sent" }] }));
    });
    expect(await sendDelegatedTask(hooks, order).done).toEqual({ sent: true });
  });

  it("answers a refusal before anything was typed as refused, and an unconfirmed write as unknown", async () => {
    const refusing = core((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: false, code: "pending_target_changed", message: "changed" });
    });
    expect(await sendDelegatedTask(refusing.hooks, order).done).toEqual({ refused: { code: "pending_target_changed", message: "changed" } });
    const lost = core((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: false, code: "submit_partial", message: "pasted" });
    });
    expect(await sendDelegatedTask(lost.hooks, order).done).toEqual({ unknown: true });
  });

  it("sends nothing once aborted before its submit, and has a submit on its way refused at its last check", async () => {
    const early = core(() => {});
    const before = sendDelegatedTask(early.hooks, order);
    before.abort();
    expect(await before.done).toMatchObject({ refused: { code: "cancelled" } });
    expect(early.frames.filter((frame) => frame["type"] === "submit")).toEqual([]);
    let submitted: (() => void) | undefined;
    const late = core((frame, tell, ) => {
      ready(frame, tell);
      // the core decides the submit after the abort: a connection that only watches is refused (authorizeSocket)
      if (frame["type"] === "submit") submitted = () => tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: false, code: "read_only", message: "watch only" });
    });
    const during = sendDelegatedTask(late.hooks, order);
    while (!submitted) await Promise.resolve();
    during.abort();
    submitted();
    expect(await during.done).toEqual({ refused: { code: "read_only", message: "watch only" } });
  });
});

describe("a delegated task through the real host", () => {
  it("is refused by the existing send guard when its pinned conversation is not the pane's, typing nothing", () =>
    withTempDir("delegation-send-", (dir) => withEnv({ HERDR_SOCKET: join(dir, "herdr.sock"), HOME: dir }, async () => {
      const fake = new FakeHcCore();
      fake.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "t" } });
      fake.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "t" } });
      fake.reportStatus("t2", { app: "codex", state: "idle" });
      const hc = new HcConnection(() => fake.transport());
      const wire = startCoreWire(hc, join(dir, "herdr.sock"));
      const writes = [spyOn(inputController, "sendText"), spyOn(inputController, "sendKeys"), spyOn(inputController, "promptAgent")];
      try {
        await withTestServer({ token: crypto.randomUUID(), machines: false, tailscaleOwner: null, registerBridge: false }, async (server) => {
          await server.statusReady;
          const book = server.context.services.core.delegations;
          const made = book.delegate("t1", "t2", "review", "k1", ["to", "t2", "review"], { from: null, to: "codex", status: "idle" },
            { binding: "a conversation the pane does not show", terminal: "t2", agent: "codex", pid: null });
          await made.sent;
          expect(book.get(made.delegation.id)?.state).toBe("failed");
          expect(book.runsDelegated("t2")).toBe(false);
          for (const write of writes) expect(write).not.toHaveBeenCalled();
          // a pane herdr moved takes its tasks along, as the host tells its pages
          server.context.services.core.broadcastAll({ type: "pane-moved", from: "t2", to: "t9" });
          expect(book.get(made.delegation.id)?.to).toBe("t9");
        });
      } finally {
        await wire.stop();
        hc.close();
      }
    })));
});

describe("a delegated task's interrupt through the real host", () => {
  it("writes no key once the pane runs another terminal than the one the task was pinned to, checked in the pane's lane", () =>
    withTempDir("delegation-interrupt-", (dir) => withEnv({ HERDR_SOCKET: join(dir, "herdr.sock"), HOME: dir }, async () => {
      const fake = new FakeHcCore();
      fake.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "t" } });
      fake.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "t" } });
      fake.reportStatus("t2", { app: "codex", state: "working" });
      const hc = new HcConnection(() => fake.transport());
      const wire = startCoreWire(hc, join(dir, "herdr.sock"));
      const keys = spyOn(inputController, "sendKeys");
      try {
        await withTestServer({ token: crypto.randomUUID(), machines: false, tailscaleOwner: null, registerBridge: false }, async (server) => {
          await server.statusReady;
          const { delegations: book, broadcastAll } = server.context.services.core;
          const made = book.delegate("t1", "t2", "review", "k1", ["to", "t2", "review"], { from: null, to: "codex", status: "working" },
            { binding: "pinned", terminal: "a terminal this pane no longer runs", agent: "codex", pid: null });
          book.receipt({ type: "task-receipt", pane_id: "t2", request_id: made.delegation.id, state: "accepted", accepted_at: 1 });
          book.receipt({ type: "task-receipt", pane_id: "t2", request_id: made.delegation.id, state: "started", turn_id: "turn-1" });
          broadcastAll({ type: "pane-status", pane_id: "t2", agent_status: "working" });
          await expect(book.cancel(made.delegation.id, "t1", false)).rejects.toMatchObject({ code: "not_running" });
          expect(keys).not.toHaveBeenCalled();
          expect(book.get(made.delegation.id)?.cancel_requested).toBeUndefined();
        });
      } finally {
        await wire.stop();
        hc.close();
      }
    })));
});
