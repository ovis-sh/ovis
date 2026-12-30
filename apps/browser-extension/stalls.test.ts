import { afterEach, expect, jest, test } from "bun:test";
import { Stalls } from "./stalls.ts";

afterEach(() => { jest.useRealTimers(); });

test("what comes right after the worker has stood still is doubted, and all that comes soon after that, so that nothing overtakes it", () => {
  jest.useFakeTimers();
  let now = 1_000_000;
  const stalls = new Stalls(() => now), passes = (ms: number, runs = true): void => { for (let left = ms; left > 0; left -= 100) { now += 100; if (runs) jest.advanceTimersByTime(100); } };
  // no page is open: nobody looks
  expect(stalls.doubts()).toBe(false);
  stalls.begins();
  passes(60_000);
  expect(stalls.doubts()).toBe(false);
  // a timer that comes a little late is none
  passes(4_000, false);
  expect(stalls.doubts()).toBe(false);
  // whether this or its timer runs first as it goes on
  for (const first of ["what comes", "the timer"]) {
    passes(20_000, false);
    if (first === "the timer") jest.advanceTimersByTime(1_000);
    expect([first, stalls.doubts()]).toEqual([first, true]);
    passes(900);
    expect(stalls.doubts()).toBe(true);
    passes(900);
    expect(stalls.doubts()).toBe(true);
    passes(2_000);
    expect(stalls.doubts()).toBe(false);
  }
  stalls.ends();
  passes(20_000, false);
  expect(stalls.doubts()).toBe(false);
});
