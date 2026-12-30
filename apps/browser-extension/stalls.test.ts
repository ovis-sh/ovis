import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { Stalls } from "./stalls.ts";

let now = 0;
beforeEach(() => { jest.useFakeTimers(); now = 1_000_000; });
afterEach(() => { jest.useRealTimers(); });
/** So long goes by, while the worker runs or stands still. */
const passes = (ms: number, runs = true): void => { for (let left = ms; left > 0; left -= 100) { now += 100; if (runs) jest.advanceTimersByTime(100); } };
const looked = (): Stalls => { const stalls = new Stalls(() => now); stalls.begins(); return stalls; };

test("what comes right after the worker has stood still is doubted, until Ovis says that somebody wants it still", () => {
  const stalls = new Stalls(() => now);
  // no page is open: nobody looks
  expect(stalls.doubts(1)).toBe(false);
  stalls.begins();
  passes(60_000);
  expect(stalls.doubts(2)).toBe(false);
  // a timer that comes a little late is none
  passes(4_000, false);
  expect(stalls.doubts(3)).toBe(false);
  // whether this or its timer runs first as it goes on
  for (const first of ["what comes", "the timer"]) {
    passes(20_000, false);
    if (first === "the timer") jest.advanceTimersByTime(1_000);
    expect([first, stalls.doubts(4)]).toEqual([first, true]);
    passes(900);
    expect([stalls.doubts(4, stalls.nth), stalls.doubts(5), stalls.doubts(5, false)]).toEqual([false, true, false]);
    passes(200);
    expect(stalls.doubts(6)).toBe(false);
  }
  stalls.ends();
  passes(20_000, false);
  expect(stalls.doubts(7)).toBe(false);
});

test("nothing overtakes what was late, however long it takes until it is known whether somebody wants that", () => {
  const stalls = looked();
  passes(7_000, false);
  expect([stalls.doubts(1), stalls.doubts(2)]).toEqual([true, true]);
  passes(3_000);
  // as a release that is said long after its press
  expect([stalls.doubts(3), stalls.doubts(1, 1), stalls.doubts(4), stalls.doubts(2, false), stalls.doubts(3, 1), stalls.doubts(4, 1), stalls.doubts(5)]).toEqual([true, false, true, false, false, false, false]);
});

test("that somebody wants it still holds for no later standstill", () => {
  const stalls = looked();
  passes(7_000, false);
  expect(stalls.doubts(1)).toBe(true);
  passes(7_000, false);
  expect([stalls.doubts(1, 1), stalls.nth, stalls.doubts(1, 2)]).toEqual([true, 2, false]);
});

test("an Ovis that never says so holds nothing up for good", () => {
  const stalls = looked();
  passes(7_000, false);
  expect(stalls.doubts(1)).toBe(true);
  passes(6_000);
  expect(stalls.doubts(2)).toBe(true);
  passes(5_000);
  expect(stalls.doubts(3)).toBe(false);
});
