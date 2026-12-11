import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalSocket, coreEndpoint, coreLockName, type PathLookup, takeCoreLock } from "./core-lock.ts";

/**
 * A case-insensitive volume, simulated (the VMs have none): its entries looked up in any case, and realpath answering
 * the case each was made in, as macOS's realpath does on APFS and HFS+.
 */
function volume(entries: readonly string[], caseInsensitive: boolean): PathLookup {
  const key = (path: string) => caseInsensitive ? path.toLowerCase() : path;
  const made = new Map(entries.map((entry) => [key(entry), entry]));
  return {
    lstat: (path) => made.has(key(path)) ? { isSymbolicLink: () => false, isDirectory: () => !path.endsWith(".sock") } : undefined,
    readlink: (path) => { throw new Error(`not a link: ${path}`); },
    realpath: (path) => {
      const entry = made.get(key(path));
      if (entry === undefined) throw Object.assign(new Error(`no such entry: ${path}`), { code: "ENOENT" });
      return entry;
    },
  };
}

it("names one socket for every case spelling of it on a case-insensitive volume, and keeps them apart on a case-sensitive one", () => {
  const made = ["/Users", "/Users/u", "/Users/u/Run", "/Users/u/Run/hc.sock"];
  const insensitive = volume(made, true);
  expect(new Set(["/Users/u/Run/hc.sock", "/users/U/run/HC.SOCK", "/USERS/u/RUN/hc.sock"].map((spelling) => canonicalSocket(spelling, insensitive)))).toEqual(new Set(["/Users/u/Run/hc.sock"]));
  // a socket not made yet takes the case of the folders that are there, and its own name as given
  expect(canonicalSocket("/users/u/run/New.sock", insensitive)).toBe("/Users/u/Run/New.sock");
  const sensitive = volume([...made, "/Users/u/run", "/Users/u/run/hc.sock"], false);
  expect(canonicalSocket("/Users/u/Run/hc.sock", sensitive)).not.toBe(canonicalSocket("/Users/u/run/hc.sock", sensitive));
});

it.skipIf(process.platform === "win32")("keeps a socket's lock key the same before and after the socket and its missing folders are made, and gives two case spellings one key", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "core-lock-key-")));
  try {
    const before = coreEndpoint(join(root, "Run", "Sub", "HC.SOCK"), "linux");
    // the socket keeps its spelling; only the key is folded
    expect(before.path).toBe(join(root, "Run", "Sub", "HC.SOCK"));
    mkdirSync(join(root, "Run", "Sub"), { recursive: true });
    writeFileSync(join(root, "Run", "Sub", "HC.SOCK"), "");
    const after = coreEndpoint(join(root, "Run", "Sub", "HC.SOCK"), "linux");
    const lower = coreEndpoint(join(root, "Run", "Sub", "hc.sock"), "linux");
    expect({ after: after.key, lower: lower.key }).toEqual({ after: before.key, lower: before.key });
    // one lock for both spellings, also here on a case-sensitive volume: a second server is refused, never let in
    const first = takeCoreLock(before, "linux");
    expect(first).not.toBeNull();
    try { expect(takeCoreLock(lower, "linux")).toBeNull(); }
    finally { first!(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("gives two spellings that a case-folding volume takes as one name one key: final sigma and sigma, ASCII case", () => {
  const key = (name: string) => coreEndpoint(`/nonexistent-${process.pid}/${name}`, "linux").key;
  expect(key("ς.sock")).toBe(key("σ.sock"));
  expect(key("Σ.SOCK")).toBe(key("σ.sock"));
  expect(key("HC.SOCK")).toBe(key("hc.sock"));
  expect(key("hc.sock")).not.toBe(key("hd.sock"));
});

it("folds a key until it no longer changes: capital sharp s, sharp s and ss share one key, as a full case fold makes them", () => {
  const key = (name: string) => coreEndpoint(`/nonexistent-${process.pid}/${name}`, "linux").key;
  expect(new Set(["ẞ.sock", "ß.sock", "ss.sock", "SS.SOCK"].map(key)).size).toBe(1);
  expect(new Set(["ς.sock", "σ.sock", "Σ.sock"].map(key)).size).toBe(1);
});

it("drops the code points a case-folding volume ignores (soft hyphen, zero-width joiners) from the key, as ext4's casefold does", () => {
  const key = (name: string) => coreEndpoint(`/nonexistent-${process.pid}/${name}`, "linux").key;
  expect(new Set(["ab.sock", "a\u00ADb.sock", "a\u200Db.sock", "a\u200Cb.sock", "A\u00ADB.SOCK"].map(key)).size).toBe(1);
  expect(key("ab.sock")).not.toBe(key("a-b.sock"));
});

it("names a Windows pipe's lock in the machine-wide namespace the pipe lives in, one name for every spelling of the pipe", () => {
  const names = ["\\\\.\\pipe\\herdr-core-u-default.sock", "\\\\.\\PIPE\\Herdr-Core-U-Default.sock", "\\\\.\\pipe\\x\\..\\herdr-core-u-default.sock"].map((pipe) => coreLockName(coreEndpoint(pipe, "win32"), "win32"));
  expect(new Set(names).size).toBe(1);
  expect(names[0]).toStartWith("Global\\ovis-core-");
});
