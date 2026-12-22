import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { slowStep } from "./slow-step.ts";

describe("a step of a script's end", () => {
  let said: string[];
  beforeEach(() => {
    said = [];
    jest.useFakeTimers();
    spyOn(console, "error").mockImplementation((line: string) => { said.push(line); });
  });
  afterEach(() => { jest.useRealTimers(); mock.restore(); });

  it("says nothing when it ends in time, however it ends", async () => {
    expect(await slowStep("quick", async () => 7)).toBe(7);
    await expect(slowStep("failing", async () => { throw new Error("no"); })).rejects.toThrow("no");
    jest.advanceTimersByTime(60_000);
    expect(said).toEqual([]);
  });

  it("names itself once after 20 s with what the look finds, and is still waited for", async () => {
    const work = Promise.withResolvers<string>();
    const step = slowStep("closing", () => work.promise, async () => "the browser gives no answer");
    jest.advanceTimersByTime(19_999);
    expect(said).toEqual([]);
    jest.advanceTimersByTime(60_000);
    await Promise.resolve();
    expect(said).toEqual(["SLOW closing: still under way after 20 s", "SLOW closing: the browser gives no answer"]);
    work.resolve("closed");
    expect(await step).toBe("closed");
  });

  it("goes on when the look fails", async () => {
    const work = Promise.withResolvers<void>();
    const step = slowStep("closing", () => work.promise, async () => { throw new Error("no ps"); });
    jest.advanceTimersByTime(20_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(said.at(-1)).toBe("SLOW closing: the look at it failed: Error: no ps");
    work.resolve();
    await step;
  });
});
