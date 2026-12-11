import { expect, it } from "bun:test";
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

it.skipIf(process.platform === "win32")("lets two cold starts that spell a socket not made yet in two cases exclude each other on a case-insensitive volume, and not on a case-sensitive one", () => {
  // a folder of this run's own: the lock names are the machine's, shared with every other run
  const run = `Run${process.pid}x${Math.floor(Math.random() * 1e9)}`;
  const made = ["/Users", "/Users/u", `/Users/u/${run}`];
  const insensitive = volume(made, true);
  const first = takeCoreLock(coreEndpoint(`/Users/u/${run}/hc.sock`, "linux", insensitive), "linux");
  expect(first).not.toBeNull();
  try { expect(takeCoreLock(coreEndpoint(`/users/U/${run.toUpperCase()}/HC.SOCK`, "linux", insensitive), "linux")).toBeNull(); }
  finally { first!(); }
  const sensitive = volume(made, false);
  const lower = takeCoreLock(coreEndpoint(`/Users/u/${run}/hc.sock`, "linux", sensitive), "linux");
  const upper = takeCoreLock(coreEndpoint(`/Users/u/${run}/HC.SOCK`, "linux", sensitive), "linux");
  try { expect({ lower: lower !== null, upper: upper !== null }).toEqual({ lower: true, upper: true }); }
  finally { lower?.(); upper?.(); }
});

it("names a Windows pipe's lock in the machine-wide namespace the pipe lives in, one name for every spelling of the pipe", () => {
  const names = ["\\\\.\\pipe\\herdr-core-u-default.sock", "\\\\.\\PIPE\\Herdr-Core-U-Default.sock", "\\\\.\\pipe\\x\\..\\herdr-core-u-default.sock"].map((pipe) => coreLockName(coreEndpoint(pipe, "win32"), "win32"));
  expect(new Set(names).size).toBe(1);
  expect(names[0]).toStartWith("Global\\ovis-core-");
});
