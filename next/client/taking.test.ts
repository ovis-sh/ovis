import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { taking } from "./taking.ts";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** A part that comes, or not, as `comes` says; what was taken in, and how often it was asked for. */
function part() {
  const now = { comes: false, gone: false, asked: 0, took: [] as string[] };
  const says = taking<{ word: string }>(async () => { now.asked += 1; if (!now.comes) throw new Error("It did not come"); return { take: ({ word }) => { now.took.push(word); } }; }, async () => now.gone);
  return { now, says };
}
/** So much time goes by, and what waits for nothing but its turn is done. */
const passes = async (ms: number): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); jest.advanceTimersByTime(ms); for (let i = 0; i < 10; i++) await Promise.resolve(); };

it("asks again by itself for a part that did not come, later each time", async () => {
  const { now, says } = part(), one = { word: "one" };
  says(one);
  await passes(0);
  for (const [ms, asked] of [[999, 1], [1, 2], [1_999, 2], [1, 3], [4_000, 4], [8_000, 5], [16_000, 6], [29_999, 6], [1, 7]] as const) { await passes(ms); expect([ms, now.asked]).toEqual([ms, asked]); }
  now.comes = true;
  await passes(30_000);
  expect(now.took).toEqual(["one"]);
  // the same word is taken in once
  says(one);
  await passes(60_000);
  expect([now.took, now.asked]).toEqual([["one"], 8]);
});

it("takes in the last word alone, whatever was asked for in vain before", async () => {
  const { now, says } = part();
  says({ word: "one" });
  await passes(500);
  says({ word: "two" });
  await passes(600);
  now.comes = true;
  await passes(60_000);
  expect(now.took).toEqual(["two"]);
});

it("asks at once with the next word, also the same one", async () => {
  const { now, says } = part(), one = { word: "one" };
  says(one);
  await passes(0);
  now.comes = true;
  says(one);
  await passes(0);
  expect([now.took, now.asked]).toEqual([["one"], 2]);
  await passes(60_000);
  expect(now.asked).toBe(2);
});

it("asks no more by itself for a part that an update has taken away", async () => {
  const { now, says } = part();
  now.gone = true;
  says({ word: "one" });
  await passes(120_000);
  expect(now.asked).toBe(1);
});
