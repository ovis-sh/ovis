import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Status } from "../protocol/v1.ts";
import { Ends } from "./herdr-ends.ts";

let folder: string, file: string, now: number;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "ovis-ends-")); file = join(folder, "ended.json"); now = Date.now(); });
afterEach(() => { setSystemTime(); rmSync(folder, { recursive: true, force: true }); });

/** Whether `p` has finished, read `seconds` after the last time, with `p` in front or another pane. */
function read(ends: Ends, change: number, status: Status, { seconds = 1, front = "p", terminal = "a" } = {}): boolean {
  setSystemTime(now += seconds * 1_000);
  return ends.of([{ pane: "p", terminal, change, status }], front).has("p");
}

it("has an agent finish that herdr calls idle after its work, wherever it is, until it works again", () => {
  const ends = new Ends(file);
  // it rested before anybody read
  expect([read(ends, 1, "idle"), read(ends, 2, "working"), read(ends, 3, "idle"), read(ends, 3, "idle", { front: "q" }), read(ends, 4, "working"), read(ends, 5, "blocked"), read(ends, 6, "unknown"), read(ends, 7, "idle", { front: "q" })])
    .toEqual([false, false, true, true, false, false, true, true]);
  // herdr's own word, and somebody at its window
  expect([read(ends, 8, "working"), read(ends, 9, "done", { front: "q" }), read(ends, 9, "idle")]).toEqual([false, false, false]);
});

it("knows it after a restart of the server, and not of a herdr that was started again", () => {
  const ends = new Ends(file);
  read(ends, 1, "working");
  read(ends, 2, "idle");
  expect([read(new Ends(file), 2, "idle"), read(new Ends(file), 2, "idle", { terminal: "b" }), read(new Ends(file), 2, "idle")]).toEqual([true, false, false]);
});

it("has the one in front finish also where nobody read while it worked, and no other: herdr knew of those", () => {
  const ends = new Ends(null);
  expect([read(ends, 1, "idle"), read(ends, 4, "idle", { seconds: 3_600 }), read(ends, 5, "working"), read(ends, 7, "idle", { seconds: 3_600, front: "q" })]).toEqual([false, true, false, false]);
});
