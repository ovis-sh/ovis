import { closeSync, constants, opendirSync, openSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { dlopen, FFIType } from "bun:ffi";
import { darwinStartTime } from "../../platform/darwin-process.ts";
import { statWords } from "../../platform/linux-process.ts";
import { forgetWindowsProcessTable } from "../../platform/windows-processes.ts";
import { windowsFileUsers } from "../../platform/windows-restart-manager.ts";

export const LOCK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;

const MAX_WINDOWS_CANDIDATES = 4096;
const WINDOWS_SCAN_TTL_MS = 5_000;
const WINDOWS_HELD_MAX_AGE_MS = 60_000;

const openKernel = () => dlopen(join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "kernel32.dll"), {
  OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
  GetProcessTimes: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
});

let kernelApi: ReturnType<typeof openKernel> | undefined;

type WindowsHolders = (path: string) => number[] | null;
const windowsHolders: WindowsHolders = (path) => windowsFileUsers([path])?.map(({ pid }) => pid) ?? null;
const holds = (getHolders: WindowsHolders, path: string, pid: number): boolean => getHolders(path)?.includes(pid) ?? false;

export function windowsLockCandidates(env: Record<string, string | undefined> = process.env, home = homedir()): string[] | null {
  const dir = join(env["ANTIGRAVITY_APP_DATA_DIR"] || join(home, ".gemini", "antigravity-cli"), "presence");
  let names: string[];
  try { names = readdirSync(dir); } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? [] : null;
  }
  const candidates = names.filter((name) => LOCK.test(name)).map((name) => join(dir, name));
  return candidates.length > MAX_WINDOWS_CANDIDATES ? null : candidates;
}

interface WindowsScan { at: number; candidates: string | null; owners: Map<number, string[]>; complete: boolean }
let windowsScan: WindowsScan | null = null;
let windowsScanning: Promise<WindowsScan> | null = null;
let windowsScanId = 0;

function invalidateWindowsScan(): void {
  windowsScan = null;
  windowsScanning = null;
  windowsScanId += 1;
}

const windowsNegative = new Map<number, { listing: string | null; result: string[] | null; scanAt: number; delay: number; next: number }>();
const windowsHeld = new Map<number, { path: string; proven: number; listing: string }>();

export function resetWindowsScanCacheForTest(): void {
  invalidateWindowsScan();
  windowsNegative.clear();
  windowsHeld.clear();
  forgetWindowsProcessTable();
}

function rememberHeld(pid: number, path: string, proven: number, listing: string): void {
  windowsNegative.delete(pid);
  windowsHeld.set(pid, { path, proven, listing });
  if (windowsHeld.size > 64) windowsHeld.delete(windowsHeld.keys().next().value!);
}

function windowsScanAll(
  getHolders: WindowsHolders = windowsHolders,
  getCandidates: () => string[] | null = windowsLockCandidates,
): Promise<WindowsScan> {
  const known = windowsScan;
  if (known && Date.now() - known.at < WINDOWS_SCAN_TTL_MS) return Promise.resolve(known);
  if (!windowsScanning) {
    const id = ++windowsScanId;
    windowsScanning = (async () => {
      const owners = new Map<number, string[]>();
      const candidates = getCandidates();
      if (candidates === null) {
        const failed: WindowsScan = { at: Date.now(), candidates: null, owners, complete: false };
        if (windowsScanId !== id) return windowsScanAll(getHolders, getCandidates);
        windowsScan = failed;
        return failed;
      }
      let complete = true;
      for (const path of candidates) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (windowsScanId !== id) break;
        const holders = getHolders(path);
        if (holders === null) complete = false;
        for (const pid of holders ?? []) owners.set(pid, [...(owners.get(pid) ?? []), path]);
      }
      const scan: WindowsScan = { at: Date.now(), candidates: JSON.stringify([...candidates].sort()), owners, complete };
      if (windowsScanId !== id) return windowsScanAll(getHolders, getCandidates);
      windowsScan = scan;
      return scan;
    })().finally(() => { windowsScanning = null; });
  }
  return windowsScanning;
}

export async function windowsHeldPaths(
  pid: number,
  getHolders: WindowsHolders = windowsHolders,
  getCandidates: () => string[] | null = windowsLockCandidates,
): Promise<string[] | null> {
  const candidates = getCandidates();
  if (candidates === null) {
    windowsHeld.delete(pid);
    invalidateWindowsScan();
    return null;
  }
  const listing = JSON.stringify([...candidates].sort());
  const now = Date.now();
  const known = windowsHeld.get(pid);
  if (known !== undefined) {
    const freshComplete = windowsScan !== null && windowsScan.complete
      && now - windowsScan.at < WINDOWS_SCAN_TTL_MS && windowsScan.candidates === listing;
    const scanOwners = freshComplete ? windowsScan!.owners.get(pid) ?? [] : null;
    const stillOnly = scanOwners !== null && scanOwners.length === 1 && scanOwners[0] === known.path
      && known.listing === listing && now - known.proven < WINDOWS_HELD_MAX_AGE_MS;
    if (stillOnly && holds(getHolders, known.path, pid)) return [known.path];
    windowsHeld.delete(pid);
    if (stillOnly) invalidateWindowsScan();
  }
  if (windowsScan && windowsScan.candidates !== listing) {
    invalidateWindowsScan();
    windowsNegative.clear();
  }
  if (!windowsScanning && (!windowsScan || now - windowsScan.at >= WINDOWS_SCAN_TTL_MS)) {
    const negative = windowsNegative.get(pid);
    if (negative && negative.listing === listing && now < negative.next) return negative.result;
  }
  const seen = windowsScan?.owners.get(pid);
  if (windowsScan?.complete && windowsScan.candidates === listing && now - windowsScan.at < WINDOWS_SCAN_TTL_MS && seen?.length === 1) {
    if (holds(getHolders, seen[0]!, pid)) { rememberHeld(pid, seen[0]!, windowsScan.at, listing); return seen; }
    invalidateWindowsScan();
  }
  const scan = await windowsScanAll(getHolders, () => candidates);
  const scanned = scan.owners.get(pid) ?? [];
  const held = scanned.filter((path) => holds(getHolders, path, pid));
  const moved = held.length !== scanned.length;
  if (moved) invalidateWindowsScan();
  else if (held.length === 1 && scan.complete && scan.candidates !== null) {
    rememberHeld(pid, held[0]!, scan.at, scan.candidates);
    return held;
  }
  const result = scan.complete && !moved ? held : null;
  const previous = windowsNegative.get(pid);
  if (previous?.scanAt !== scan.at) {
    const base = previous?.listing === scan.candidates ? previous.delay : WINDOWS_SCAN_TTL_MS / 2;
    const delay = Math.min(base * 2, 60_000);
    windowsNegative.set(pid, { listing: scan.candidates, result, scanAt: scan.at, delay, next: scan.at + delay });
    if (windowsNegative.size > 64) windowsNegative.delete(windowsNegative.keys().next().value!);
  }
  return result;
}

/** Use raw kernel birth times on either side of the lock scan, not rounded ps output. */
export function processIdentity(pid: number): { started: string } | null {
  if (process.platform === "linux") {
    const ticks = statWords(readFileSync(`/proc/${pid}/stat`, "utf8"))?.[19];
    if (!ticks || !/^\d+$/.test(ticks)) return null;
    return { started: `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${ticks}` };
  }
  if (process.platform === "darwin") {
    const micros = darwinStartTime(pid);
    return micros === null ? null : { started: `darwin:${micros}` };
  }
  if (process.platform === "win32") {
    try {
      const kernel = kernelApi ??= openKernel();
      const handle = kernel.symbols.OpenProcess(0x1000, 0, pid);
      if (handle === null || handle === undefined) return null;
      try {
        const dates = Buffer.alloc(32);
        if (!kernel.symbols.GetProcessTimes(handle, dates, dates.subarray(8), dates.subarray(16), dates.subarray(24))) return null;
        const created = dates.readBigUInt64LE(0);
        return created > 0n ? { started: `win32:${created}` } : null;
      } finally { kernel.symbols.CloseHandle(handle); }
    } catch { return null; }
  }
  return null;
}

function presence(path: string): boolean {
  return basename(dirname(path)) === "presence" && LOCK.test(basename(path));
}

/** An open but unconfirmed presence file proves neither a session nor an unused start screen. */
export async function heldPaths(pid: number): Promise<string[] | null> {
  if (process.platform === "darwin") return darwinLocks(pid);
  if (process.platform === "win32") return windowsHeldPaths(pid);
  if (process.platform !== "linux") return null;
  const dir = opendirSync(`/proc/${pid}/fd`);
  const paths: string[] = [];
  try {
    let count = 0;
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (++count > 4096) return null;
      const fd = `/proc/${pid}/fd/${entry.name}`;
      let path: string;
      try { path = readlinkSync(fd); } catch (error) {
        // A descriptor closed before it could be named (including /proc/self/fd's listing).
        // An unreadable descriptor, in contrast, could still hold another lock.
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        throw error;
      }
      if (path.endsWith(" (deleted)") && presence(path.slice(0, -" (deleted)".length))) return null;
      if (!presence(path)) continue;
      const held = statSync(fd, { bigint: true });
      const file = statSync(path, { bigint: true });
      if (!file.isFile() || file.nlink !== 1n || file.dev !== held.dev || file.ino !== held.ino) return null;
      // The descriptor can be inherited, waiting for the lock, or merely open for reading.
      const info = readFileSync(`/proc/${pid}/fdinfo/${entry.name}`, "utf8");
      const exclusive = new RegExp(`^lock:\\s+\\d+: (?:FLOCK|POSIX)\\s+ADVISORY\\s+WRITE\\s+${pid}\\s+[0-9a-fA-F]+:[0-9a-fA-F]+:${file.ino}\\s+0\\s+EOF\\s*$`, "m");
      if (!exclusive.test(info) || readlinkSync(fd) !== path) return null;
      paths.push(path);
    }
  } finally { dir.closeSync(); }
  return paths;
}

async function lsof(args: string[]): Promise<string[] | null> {
  const child = Bun.spawn(["/usr/sbin/lsof", "-nPwX", "-FpfDtin", ...args], {
    env: process.env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000,
  });
  const text = await new Response(child.stdout).text();
  if (await child.exited !== 0 || text.length > 1024 * 1024 || !text.endsWith("\n")) return null;
  return text.slice(0, -1).split("\nf");
}

// Darwin's lsof leaves the lock field blank even for flock(LOCK_EX). Only an exclusive
// lock refuses a nonblocking shared open. Never take or wait for an exclusive lock.
function darwinExclusive(path: string): boolean {
  const O_SHLOCK = 0x10;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_SHLOCK);
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EAGAIN";
  }
  closeSync(fd);
  return false;
}

export async function darwinLocks(pid: number, list = lsof): Promise<string[] | null> {
  const [owner, ...records] = await list(["-a", "-p", String(pid)]) ?? [];
  if (owner !== `p${pid}` || !records.length || records.length > 4096) return null;
  const paths: string[] = [];
  for (const record of records) {
    const [fd, ...fields] = record.split("\n");
    if (!fd || !/^\d+$/.test(fd)) continue;
    const name = fields.find(field => field.startsWith("n"))?.slice(1);
    if (!name && fields.includes("tNPOLICY")) continue;
    if (!name) return null;
    if (!presence(name)) continue;
    const file = statSync(name, { bigint: true });
    const device = fields.find(field => field.startsWith("D"))?.slice(1);
    if (!file.isFile() || file.nlink !== 1n || !device || file.dev !== BigInt(device)
      || !fields.includes(`i${file.ino}`) || !darwinExclusive(name)) return null;
    // An opener beside the actual owner is ambiguous. Ask about this inode without
    // the pid filter, bracketed by exclusive probes. A second user adds a record.
    const users = await list(["--", name]);
    if (users?.length !== 2 || users[0] !== owner || users[1] !== record || !darwinExclusive(name)) return null;
    paths.push(name);
  }
  return paths;
}
