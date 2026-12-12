import { describe, expect, test } from "bun:test";
import { InputLedger } from "../terminal/input-ledger.ts";
import { ScreenWrites } from "../terminal/screen-writes.ts";
import { TypingLeases } from "../terminal/typing-lease.ts";
import { handleScreenRequest, SCREEN_WRITE_PATH, SCREEN_WRITTEN_PATH } from "./screen-routes.ts";

const post = (path: string, body: unknown) => new Request(`http://127.0.0.1:7421${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("the screen's write gate routes", () => {
  test("only this PC's own window, for the core this server serves, gets a ticket; written ends it once", async () => {
    const ledger = new InputLedger(new TypingLeases());
    const deps = { writes: new ScreenWrites(ledger), core: async () => "c1" };
    const ask = { terminal: "t1", core: "c1", screen: "s1" };
    const statusOf = (response: Response | null) => response?.status;

    expect(statusOf(await handleScreenRequest(post(SCREEN_WRITE_PATH, ask), SCREEN_WRITE_PATH, false, deps))).toBe(403);
    expect(statusOf(await handleScreenRequest(post(SCREEN_WRITE_PATH, { ...ask, core: "c2" }), SCREEN_WRITE_PATH, true, deps))).toBe(409);
    expect(ledger.mark("t1")).toBe(0);

    const admitted = await handleScreenRequest(post(SCREEN_WRITE_PATH, ask), SCREEN_WRITE_PATH, true, deps);
    const { ticket } = await admitted!.json() as { ticket: string };
    expect(ledger.mark("t1")).toBe(1);
    const written = () => handleScreenRequest(post(SCREEN_WRITTEN_PATH, { ticket }), SCREEN_WRITTEN_PATH, true, deps);
    expect([statusOf(await written()), statusOf(await written())]).toEqual([200, 404]);
    expect(await handleScreenRequest(post("/api/pane/input", ask), "/api/pane/input", true, deps)).toBeNull();
  });
});
