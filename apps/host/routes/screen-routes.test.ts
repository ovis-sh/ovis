import { describe, expect, test } from "bun:test";
import { InputLedger } from "../terminal/input-ledger.ts";
import { SCREEN_WRITE_TTL_MS, ScreenWrites } from "../terminal/screen-writes.ts";
import { TypingLeases } from "../terminal/typing-lease.ts";
import { handleScreenRequest, SCREEN_DIRECT_PATH, SCREEN_WRITE_PATH, SCREEN_WRITTEN_PATH } from "./screen-routes.ts";

const post = (path: string, body: unknown) => new Request(`http://127.0.0.1:7421${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("the screen's write gate routes", () => {
  test("only this PC's own window, for the core this server serves, gets a ticket and its life; only its screen and core end it, once", async () => {
    const ledger = new InputLedger(new TypingLeases());
    const deps = { writes: new ScreenWrites(ledger), core: async () => "c1" };
    const ask = { terminal: "t1", core: "c1", screen: "s1" };
    const statusOf = (response: Response | null) => response?.status;

    expect(statusOf(await handleScreenRequest(post(SCREEN_WRITE_PATH, ask), SCREEN_WRITE_PATH, false, deps))).toBe(403);
    expect(statusOf(await handleScreenRequest(post(SCREEN_WRITE_PATH, { ...ask, core: "c2" }), SCREEN_WRITE_PATH, true, deps))).toBe(409);
    expect(ledger.mark("t1")).toBe(0);

    const admitted = await handleScreenRequest(post(SCREEN_WRITE_PATH, ask), SCREEN_WRITE_PATH, true, deps);
    const { ticket, ttl_ms } = await admitted!.json() as { ticket: string; ttl_ms: number };
    expect([ledger.mark("t1"), ttl_ms]).toEqual([1, SCREEN_WRITE_TTL_MS]);
    const written = (body: Record<string, unknown>) => handleScreenRequest(post(SCREEN_WRITTEN_PATH, { ticket, screen: "s1", core: "c1", outcome: "handed", ...body }), SCREEN_WRITTEN_PATH, true, deps);
    expect([statusOf(await written({ outcome: "maybe" })), statusOf(await written({ screen: "s2" })), statusOf(await written({})), statusOf(await written({}))]).toEqual([400, 404, 200, 404]);
    expect(await handleScreenRequest(post("/api/pane/input", ask), "/api/pane/input", true, deps)).toBeNull();
  });

  test("a direct write is reported by this PC's own window for the core this server serves, and leaves the pane with no grant", async () => {
    const leases = new TypingLeases();
    const deps = { writes: new ScreenWrites(new InputLedger(leases), undefined, leases), core: async () => "c1" };
    const ask = { terminal: "t1", core: "c1", screen: "s1" };
    const statusOf = (response: Response | null) => response?.status;
    expect([
      statusOf(await handleScreenRequest(post(SCREEN_DIRECT_PATH, ask), SCREEN_DIRECT_PATH, false, deps)),
      statusOf(await handleScreenRequest(post(SCREEN_DIRECT_PATH, { ...ask, core: "c2" }), SCREEN_DIRECT_PATH, true, deps)),
      statusOf(await handleScreenRequest(post(SCREEN_DIRECT_PATH, ask), SCREEN_DIRECT_PATH, true, deps)),
    ]).toEqual([403, 409, 200]);
    const frames: unknown[] = [];
    leases.request("t1", "browser", (frame) => frames.push(frame));
    expect(frames).toEqual([{ type: "lease-end", pane_id: "t1", reason: "refused" }]);
  });
});
