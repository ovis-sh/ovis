import { afterEach, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RuntimeAgents, setRuntime, startRuntime } from "../herdr-core/runtime.ts";
import { guardLibrary } from "./owner-guard.ts";
import { claimStateFolder, holdStateFolder, StateFolderRefusal, stateFolderRefusal } from "./state-folder.ts";

let cleanup = () => {};
/** herdr-core's start points HERDR_SOCKET at its adapter: put back for the files that run after these */
const previousSocket = process.env["HERDR_SOCKET"];
afterEach(() => {
  cleanup();
  cleanup = () => {};
  setRuntime(null);
  if (previousSocket === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = previousSocket;
});

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-state-folder-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  return dir;
}

/** herdr-core's real start on a stand-in hc, no agents and no login shell: nothing of the developer's own is read or run */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const startCore = (dir: string) => {
  setRuntime("herdr-core");
  return startRuntime(dir, noAgents, async () => ({ bin: "/nonexistent/hc", version: "0.1.23" }), async () => ({}));
};

it.skipIf(process.platform === "win32")("makes a missing folder this account's alone, and claims it again as it is", () => {
  const state = join(scratch(), "a", "state");
  claimStateFolder(state, { heldHere: false })();
  expect(statSync(state).mode & 0o777).toBe(0o700);
  claimStateFolder(state, { heldHere: false })();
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

it.skipIf(process.platform === "win32")("refuses a folder herdr-core holds, unless this server is the one serving it", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const release = holdStateFolder(state);
  try {
    expect(() => claimStateFolder(state, { heldHere: false })).toThrow(StateFolderRefusal);
    claimStateFolder(state, { heldHere: release })();
  } finally { release(); }
});

it.skipIf(process.platform === "win32")("keeps herdr-core out for as long as a server serving herdr holds its lease, and lets it in after", async () => {
  const dir = scratch();
  const lease = claimStateFolder(dir, { heldHere: false });
  await expect(startCore(dir)).rejects.toThrow(/Another Ovis owns this state directory/);
  lease();
  const core = await startCore(dir);
  if (core === null) throw new Error("herdr-core did not start");
  await core.stop();
});

it.skipIf(process.platform === "win32")("keeps a server that would serve herdr out for as long as herdr-core serves the folder", async () => {
  const dir = scratch();
  const core = await startCore(dir);
  if (core === null) throw new Error("herdr-core did not start");
  try {
    expect(() => claimStateFolder(dir, { heldHere: false })).toThrow(StateFolderRefusal);
  } finally { await core.stop(); }
  claimStateFolder(dir, { heldHere: false })();
});

it.skipIf(process.platform === "win32")("lets servers that serve herdr share their leases on one folder", () => {
  const dir = scratch();
  const first = claimStateFolder(dir, { heldHere: false });
  const second = claimStateFolder(dir, { heldHere: false });
  expect(() => holdStateFolder(dir)).toThrow(StateFolderRefusal);
  first();
  second();
});

/** The folder at `state` swapped for another real folder of this account's the moment its lock is taken: after every look by name, on the folder it opened. */
function swappedAtLock(state: string): void {
  let swapped = false;
  guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => {
    delete guardLibrary.posix;
    // once, as the lock is taken: the same wrapped calls let go of it later
    if (!swapped) {
      swapped = true;
      renameSync(state, `${state}.old`);
      mkdirSync(state, { mode: 0o700 });
    }
    return calls.flock(fd, operation);
  } });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.posix; restore(); };
}

it.skipIf(process.platform === "win32")("refuses a folder replaced between its check and its lease, and writes nothing in the one there now", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  swappedAtLock(state);
  expect(() => claimStateFolder(state, { heldHere: false })).toThrow(/changed while it was checked/);
  expect(readdirSync(state)).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses herdr-core's hold on a folder replaced between its check and its lock", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  swappedAtLock(state);
  expect(() => holdStateFolder(state)).toThrow(/changed while it was checked/);
});

it.skipIf(process.platform === "win32")("lets this server's own herdr-core hold pass only while the folder at that path is the one it holds", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const held = holdStateFolder(state);
  try {
    claimStateFolder(state, { heldHere: held })();
    renameSync(state, `${state}.old`);
    mkdirSync(state, { mode: 0o700 });
    expect(() => claimStateFolder(state, { heldHere: held })).toThrow(/changed while it was checked/);
  } finally { held(); }
});

it.skipIf(process.platform === "win32")("changes no mode of a folder another Ovis serving herdr-core holds when its own start is refused", async () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o750);
  const other = holdStateFolder(state);
  try {
    await expect(startCore(state)).rejects.toThrow(/Another Ovis owns this state directory/);
    expect(statSync(state).mode & 0o777).toBe(0o750);
  } finally { other(); }
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a parent repairs the mode of the folder it checked alone, not of one a link puts in its place right before", () => {
  const dir = scratch();
  const state = join(dir, "state");
  const shared = join(dir, "shared");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o300);
  mkdirSync(shared, { mode: 0o700 });
  chmodSync(shared, 0o750);
  const real = fs.accessSync;
  // the look at whether the folder may be read finds it may not, and a link to another folder takes its place at once
  const swap = spyOn(fs, "accessSync").mockImplementation(((path: fs.PathLike, mode?: number) => {
    try { real(path, mode); }
    finally {
      swap.mockRestore();
      renameSync(state, `${state}.real`);
      symlinkSync(shared, state);
    }
  }) as typeof fs.accessSync);
  const restore = cleanup;
  cleanup = () => { swap.mockRestore(); chmodSync(`${state}.real`, 0o700); restore(); };
  const refused = stateFolderRefusal(state, { OVIS_STATE_DIR: state });
  expect(statSync(shared).mode & 0o777).toBe(0o750);
  expect(refused).toContain("Ovis cannot start");
});

it.skipIf(process.platform === "win32")("makes no folder in the place of the one this server holds, when that one was moved away", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const held = holdStateFolder(state);
  try {
    renameSync(state, `${state}.old`);
    expect(() => claimStateFolder(state, { heldHere: held })).toThrow(/changed while it was checked/);
    expect(existsSync(state)).toBe(false);
  } finally { held(); }
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("changes no mode of an owner's folder it may not read when another Ovis's hold refuses its start", async () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const other = holdStateFolder(state);
  chmodSync(state, 0o300);
  try {
    await expect(startCore(state)).rejects.toThrow(/Another Ovis owns this state directory/);
    expect(statSync(state).mode & 0o777).toBe(0o300);
  } finally { chmodSync(state, 0o700); other(); }
});
