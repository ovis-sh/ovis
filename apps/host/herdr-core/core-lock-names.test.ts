import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalSocket, coreEndpoint, CoreLockRefusal, coreLockName, type PathLookup, takeCoreLock } from "./core-lock.ts";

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

it("keys a socket name of printable ASCII by its ASCII lower case: two case spellings share one key, exactly that", () => {
  const folder = `/nonexistent-${process.pid}`;
  const key = (name: string) => coreEndpoint(`${folder}/${name}`, "linux").key;
  expect([key("AB.sock"), key("ab.sock"), key("ss.sock"), key("SS.SOCK")]).toEqual([`${folder}/ab.sock`, `${folder}/ab.sock`, `${folder}/ss.sock`, `${folder}/ss.sock`]);
  expect(key("hc.sock")).not.toBe(key("hd.sock"));
});

it("refuses a socket name with any non-ASCII character, in the name or a folder not made yet, which a case-folding volume could take as another name", () => {
  const refused = (path: string): boolean => { try { coreEndpoint(path, "linux"); return false; } catch (error) { return error instanceof CoreLockRefusal; } };
  const folder = `/nonexistent-${process.pid}`;
  for (const name of ["ß.sock", "ẞ.sock", "ς.sock", "a\u00ADb.sock", "x\u0345\u0301.sock", "x\u0345\u00AD\u0301.sock", "작업.sock", "hc\u0001.sock"]) {
    expect({ name, refused: refused(`${folder}/${name}`) }).toEqual({ name, refused: true });
  }
  expect(refused(`${folder}/작업/hc.sock`)).toBe(true);
});

it.skipIf(process.platform === "win32")("keys a socket in a folder already there by that folder's own name, non-ASCII included", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "core-lock-key-")));
  try {
    mkdirSync(join(root, "작업"));
    expect(coreEndpoint(join(root, "작업", "HC.sock"), "linux").key).toBe(`${root.toLowerCase()}/작업/hc.sock`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("names a Windows pipe's lock in the machine-wide namespace the pipe lives in, one name for every spelling of the pipe", () => {
  const names = ["\\\\.\\pipe\\herdr-core-u-default.sock", "\\\\.\\PIPE\\Herdr-Core-U-Default.sock", "\\\\.\\pipe\\x\\..\\herdr-core-u-default.sock"].map((pipe) => coreLockName(coreEndpoint(pipe, "win32"), "win32"));
  expect(new Set(names).size).toBe(1);
  expect(names[0]).toStartWith("Global\\ovis-core-");
});
