import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { moveTried } from "./move-history.ts";

const dirs: string[] = [];
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), "move-history-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("no move was ever tried on a folder with no journal of this server's", () => {
  const dir = folder();
  writeFileSync(join(dir, "runtime-move-9999.json"), JSON.stringify({ id: "other", state: "done", ended: [], left: [] }));
  expect(moveTried(dir, 7421)).toBe(false);
});

test("a done move, set aside after the switch back and its terminals closed, still counts as tried", () => {
  const dir = folder();
  writeFileSync(join(dir, "runtime-move-7421.m1.json"), JSON.stringify({ id: "m1", state: "done", ended: [], left: [] }));
  expect(moveTried(dir, 7421)).toBe(true);
});

test("a move rolled back, still in its journal, counts as tried", () => {
  const dir = folder();
  writeFileSync(join(dir, "runtime-move-7421.json"), JSON.stringify({ id: "m2", state: "rolled_back", reason: "agent_busy", ended: [], left: [] }));
  expect(moveTried(dir, 7421)).toBe(true);
});
