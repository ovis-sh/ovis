import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimStateFolder, holdStateFolder, StateFolderRefusal } from "./state-folder.ts";

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
});

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-state-folder-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  return dir;
}

it.skipIf(process.platform === "win32")("makes a missing folder this account's alone, and claims it again as it is", () => {
  const state = join(scratch(), "a", "state");
  claimStateFolder(state, { heldHere: false });
  expect(statSync(state).mode & 0o777).toBe(0o700);
  claimStateFolder(state, { heldHere: false });
  expect(readdirSync(state)).toEqual([]);
});

it("refuses a link, as a Windows junction is one, and leaves what it points to as it was", () => {
  const dir = scratch();
  const target = join(dir, "target");
  mkdirSync(target);
  symlinkSync(target, join(dir, "state"), "junction");
  for (const platform of ["linux", "win32"] as const) {
    expect(() => claimStateFolder(join(dir, "state"), { heldHere: false }, platform)).toThrow(StateFolderRefusal);
  }
  expect(readdirSync(target)).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses a folder another holder keeps, unless this server is that holder", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const release = holdStateFolder(state);
  try {
    expect(() => claimStateFolder(state, { heldHere: false })).toThrow(StateFolderRefusal);
    claimStateFolder(state, { heldHere: true });
  } finally { release(); }
  claimStateFolder(state, { heldHere: false });
});
