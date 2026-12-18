import { describe, expect, it } from "bun:test";
import { CLAUDE_CONFIRM_SETTLE_MS, claudeInputReadySettled } from "./composer.ts";

const expected = { pasted: "hello" };

describe("claudeInputReadySettled", () => {
  it("answers true once a later read settles, so a redraw between reads does not withhold the Enter", async () => {
    let reads = 0;
    const ready = async () => ++reads >= 3;
    expect(await claudeInputReadySettled("p", undefined, expected, false, ready)).toBe(true);
    expect(reads).toBe(3);
  });

  it("answers false after the settle window when the box never matches, as a user's draft never does", async () => {
    let reads = 0;
    const ready = async () => { reads++; return false; };
    const started = Date.now();
    expect(await claudeInputReadySettled("p", undefined, expected, false, ready)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(CLAUDE_CONFIRM_SETTLE_MS - 200);
    expect(reads).toBeGreaterThan(3);
  });

  it("does not retry a throw", async () => {
    let reads = 0;
    const ready = async () => { reads++; throw new Error("gone"); };
    await expect(claudeInputReadySettled("p", undefined, expected, false, ready)).rejects.toThrow("gone");
    expect(reads).toBe(1);
  });
});
