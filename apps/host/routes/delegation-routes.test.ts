import { expect, it } from "bun:test";
import { join } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATIONS_PATH, SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { createHttpTransport, createNativeClient, type NativeClient } from "../../../packages/sdk/core.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { withTestServer } from "../server-test-helpers.ts";
import type { DelegationBook } from "../core/index.ts";

interface Served {
  readonly origin: string;
  readonly book: DelegationBook;
  readonly sdk: NativeClient;
  /** a request with the server's token, as an agent's SDK sends it (its client header), or as a page sends it (`page`) */
  readonly ask: (path: string, body: unknown, page?: boolean) => Promise<{ status: number; code: string | undefined; json: Record<string, unknown> | null }>;
}

/** A server over a herdr-core with panes t1 (a shell), t2 (Codex) and t3 (Claude Code) in one workspace. */
function served(run: (served: Served) => Promise<void>) {
  return withTempDir("delegations-", (dir) => withEnv({ HERDR_SOCKET: join(dir, "herdr.sock"), HOME: dir }, async () => {
    const core = new FakeHcCore();
    for (let pane = 0; pane < 3; pane++) core.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "tab" } });
    core.reportStatus("t2", { app: "codex", state: "idle" });
    core.reportStatus("t3", { app: "claude", state: "idle" });
    const hc = new HcConnection(() => core.transport());
    const wire = startCoreWire(hc, join(dir, "herdr.sock"));
    const token = crypto.randomUUID();
    try {
      await withTestServer({ token, machines: false, tailscaleOwner: null, registerBridge: false }, async (server) => {
        await server.statusReady;
        const origin = `http://127.0.0.1:${server.port}`;
        await run({
          origin, book: server.context.services.core.delegations,
          sdk: createNativeClient({ transport: createHttpTransport({ url: origin, token }) }),
          ask: async (path, body, page = false) => {
            const headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
            if (page) headers["origin"] = origin;
            else headers[SDK_CLIENT_HEADER] = "sdk";
            const response = await fetch(`${origin}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
            const json = await response.json().catch(() => null) as Record<string, unknown> | null;
            return { status: response.status, code: (json?.["error"] as { code?: string } | undefined)?.code, json };
          },
        });
      });
    } finally {
      await wire.stop();
      hc.close();
    }
  }));
}

const agents = { from: "claude", to: "codex" };

it("leaves a delegated task's approvals with its person: an agent's answer, text or keys there are refused", () =>
  served(async ({ ask, book }) => {
    const { delegation } = book.create("t3", "t2", "implement it", "k1", agents);
    for (const [path, body] of [
      ["/api/pane/prompt/answer", { pane_id: "t2", prompt_id: "card-1", option_index: 0 }],
      ["/api/pane/input", { pane_id: "t2", text: "1\r" }],
      ["/api/pane/keys", { pane_id: "t2", keys: ["enter"] }],
    ] as const) {
      expect(await ask(path, body)).toMatchObject({ status: 403, code: "delegation_approval" });
      // the person's page is let through to the route itself, which answers as it always does
      expect((await ask(path, body, true)).code).not.toBe("delegation_approval");
    }
    // another pane, and the same pane once the task ended, are the routes' own again
    expect((await ask("/api/pane/keys", { pane_id: "t1", keys: ["enter"] })).code).not.toBe("delegation_approval");
    book.receipt({ type: "task-receipt", pane_id: "t2", request_id: delegation.id, state: "accepted", accepted_at: 1 });
    book.receipt({ type: "task-receipt", pane_id: "t2", request_id: delegation.id, state: "finished" });
    expect((await ask("/api/pane/keys", { pane_id: "t2", keys: ["enter"] })).code).not.toBe("delegation_approval");
  }));

it("refuses a task for a pane with no verified conversation before anything is recorded or sent", () =>
  served(async ({ ask, book }) => {
    expect(await ask(DELEGATE_PATH, { from: "t3", to: "t1", target: "x", message: "do it", key: "k1" }))
      .toMatchObject({ status: 409, code: "delegation_target_required" });
    expect(await ask(DELEGATE_PATH, { from: "t3", to: "t2", message: "do it", key: "k1" }))
      .toMatchObject({ status: 409, code: "delegation_target_required" });
    expect(await ask(DELEGATE_PATH, { from: "t3", to: "t9", target: "x", message: "do it", key: "k1" }))
      .toMatchObject({ status: 404, code: "pane_not_found" });
    expect(book.list()).toEqual([]);
  }));

it("records a task once per key, names both agents, and refuses the way back", () =>
  served(async ({ ask, book }) => {
    const first = await ask(DELEGATE_PATH, { from: "t3", to: "t2", target: "binding", message: "implement it", key: "k1" });
    expect(first.status).toBe(201);
    expect(first.json?.["delegation"]).toMatchObject({ from: "t3", from_agent: "claude", to: "t2", to_agent: "codex", summary: "implement it", state: "sent" });
    const again = await ask(DELEGATE_PATH, { from: "t3", to: "t2", target: "binding", message: "implement it", key: "k1" });
    expect(again).toMatchObject({ status: 200, json: { delegation: first.json?.["delegation"], replayed: true } });
    expect(await ask(DELEGATE_PATH, { from: "t3", to: "t2", target: "binding", message: "other", key: "k1" }))
      .toMatchObject({ status: 409, code: "delegation_key_reused" });
    expect(await ask(DELEGATE_PATH, { from: "t2", to: "t3", target: "binding", message: "review it", key: "k2" }))
      .toMatchObject({ status: 409, code: "delegation_loop" });
    expect(book.list()).toHaveLength(1);
  }));

it("lets the delegator or a person cancel a task, and no other pane", () =>
  served(async ({ ask, book, sdk }) => {
    const { delegation } = book.create("t3", "t2", "implement it", "k1", agents);
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id })).toMatchObject({ status: 403, code: "delegation_not_delegator" });
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id, by: "t1" })).toMatchObject({ status: 403, code: "delegation_not_delegator" });
    expect(book.get(delegation.id)?.state).toBe("sent");
    // a page names no pane: a person may cancel any task
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id }, true)).toMatchObject({ status: 200, json: { delegation: { state: "cancelled" } } });
    const second = book.create("t3", "t2", "another", "k2", agents).delegation;
    expect(await sdk.sessions.cancelDelegation(second.id, { by: "t3", takeBack: true })).toMatchObject({ state: "cancelled", taken_back: true });
    await expect(sdk.sessions.cancelDelegation(second.id, { by: "t1" })).rejects.toMatchObject({ code: "delegation_not_delegator" });
  }));

it("answers a read that waits only once a task changed, and lists the tasks of one pane", () =>
  served(async ({ book, sdk }) => {
    const { delegation } = book.create("t3", "t2", "implement it", "k1", agents);
    const waited = sdk.sessions.delegations({ id: delegation.id, since: delegation.updated_at, waitMs: 30_000 });
    let settled = false;
    void waited.then(() => { settled = true; });
    // the read is in: the host lists tasks without the change, then waits for it
    expect((await sdk.sessions.delegations({ paneId: "t2" })).map((each) => each.id)).toEqual([delegation.id]);
    expect(settled).toBe(false);
    book.receipt({ type: "task-receipt", pane_id: "t2", request_id: delegation.id, state: "accepted", accepted_at: 1 });
    expect((await waited)[0]).toMatchObject({ id: delegation.id, state: "accepted" });
    expect(await sdk.sessions.delegations({ paneId: "t1" })).toEqual([]);
    expect(await sdk.sessions.delegations()).toHaveLength(1);
  }));

it("says before any send that a pane with no target takes no task, and names its Terminal", () =>
  served(async ({ sdk, book }) => {
    await expect(sdk.sessions.delegate({ from: "t3", to: "t1", message: "do it", key: "k1" }))
      .rejects.toMatchObject({ kind: "unsupported", code: "delegation_target_required", details: { pane_id: "t1", terminal: "t1" } });
    expect(book.list()).toEqual([]);
    expect(DELEGATIONS_PATH).toBe("/api/delegations");
  }));
