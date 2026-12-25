import { dlopen, FFIType, ptr } from "bun:ffi";
import { closeSync, constants, lstatSync, opendirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
export interface PaneProcesses { processes: readonly { pid: number; argv: readonly string[] }[]; session: string | null; past?: true }

export const LOCK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOG = join(".system_generated", "logs", "transcript_full.jsonl");
const MAX_ENTRIES = 4096, RM_BATCH = 1024, RM_INFO_SIZE = 668, CACHE_TTL_MS = 5_000, MAX_CACHE = 256;
const FILETIME_EPOCH_MS = 11_644_473_600_000n;

const presence = (path: string): boolean => basename(dirname(path)) === "presence" && LOCK.test(basename(path));
const isAgyName = (name: string | undefined, platform = process.platform): boolean => {
  if (!name) return false;
  return platform === "win32" ? /(?:^|[\\/])agy(?:\.exe)?$/i.test(name) : /(?:^|[\\/])(?:agy|antigravity)$/.test(name);
};

interface LinuxHit { fd: string; raw: string; dev: bigint; ino: bigint }

function linuxFdLock(pid: number, name: string): LinuxHit | null | false {
  const fd = `/proc/${pid}/fd/${name}`;
  let raw: string;
  try { raw = readlinkSync(fd); } catch (error) {
    // A descriptor closed before it could be named (including /proc/self/fd's listing).
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
  if (raw.endsWith(" (deleted)") && presence(raw.slice(0, -" (deleted)".length))) return null;
  if (!presence(raw)) return false;
  const held = statSync(fd, { bigint: true }), file = statSync(raw, { bigint: true });
  if (!file.isFile() || file.nlink !== 1n || file.dev !== held.dev || file.ino !== held.ino) return null;
  // The descriptor can be inherited, waiting for the lock, or merely open for reading.
  const info = readFileSync(`/proc/${pid}/fdinfo/${name}`, "utf8");
  const exclusive = new RegExp(`^lock:\\s+\\d+: (?:FLOCK|POSIX)\\s+ADVISORY\\s+WRITE\\s+${pid}\\s+[0-9a-fA-F]+:[0-9a-fA-F]+:${file.ino}\\s+0\\s+EOF\\s*$`, "m");
  if (!exclusive.test(info) || readlinkSync(fd) !== raw) return null;
  return { fd: name, raw, dev: file.dev, ino: file.ino };
}

function scanLinuxFds(pid: number): LinuxHit[] | null {
  const dir = opendirSync(`/proc/${pid}/fd`);
  const hits: LinuxHit[] = [];
  try {
    let count = 0;
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (++count > MAX_ENTRIES) return null;
      const hit = linuxFdLock(pid, entry.name);
      if (hit === false) continue;
      if (hit === null) return null;
      hits.push(hit);
    }
  } finally { dir.closeSync(); }
  return hits;
}

async function lsof(args: string[]): Promise<string[] | null> {
  const child = Bun.spawn(["/usr/sbin/lsof", "-nPwX", "-FpfDtin", ...args], {
    env: process.env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3_000,
  });
  const text = await new Response(child.stdout).text();
  if (await child.exited !== 0 || text.length > 1024 * 1024 || !text.endsWith("\n")) return null;
  return text.slice(0, -1).split("\nf");
}

/** Darwin's lsof leaves the lock field blank even for flock(LOCK_EX); only an exclusive lock refuses a nonblocking shared open. */
function darwinExclusive(path: string): boolean {
  const O_SHLOCK = 0x10;
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_SHLOCK); }
  catch (error) { return error instanceof Error && "code" in error && error.code === "EAGAIN"; }
  closeSync(fd);
  return false;
}

export async function darwinLocks(pid: number, list = lsof, exclusive = darwinExclusive): Promise<string[] | null> {
  const [owner, ...records] = await list(["-a", "-p", String(pid)]) ?? [];
  if (owner !== `p${pid}` || !records.length || records.length > MAX_ENTRIES) return null;
  const paths: string[] = [];
  for (const record of records) {
    const [fd, ...fields] = record.split("\n");
    if (!fd || !/^\d+$/.test(fd)) continue;
    const name = fields.find((field) => field.startsWith("n"))?.slice(1);
    if (!name && fields.includes("tNPOLICY")) continue;
    if (!name) return null;
    if (!presence(name)) continue;
    const file = statSync(name, { bigint: true });
    const device = fields.find((field) => field.startsWith("D"))?.slice(1);
    if (!file.isFile() || file.nlink !== 1n || !device || file.dev !== BigInt(device) || !fields.includes(`i${file.ino}`) || !exclusive(name)) return null;
    // An opener beside the actual owner is ambiguous: confirm sole opener bracketed by exclusive probes.
    const users = await list(["--", name]);
    if (users?.length !== 2 || users[0] !== owner || users[1] !== record || !exclusive(name)) return null;
    paths.push(name);
  }
  return paths;
}

/** An open but unconfirmed presence file proves neither a session nor an unused start screen. */
export async function heldPaths(pid: number): Promise<string[] | null> {
  if (process.platform === "darwin") return darwinLocks(pid);
  if (process.platform !== "linux") return null;
  return scanLinuxFds(pid)?.map((hit) => hit.raw) ?? null;
}

let linuxBootId: string | undefined;
function linuxIdentity(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8"), close = stat.lastIndexOf(") ");
    const ticks = close < 0 ? undefined : stat.slice(close + 2).split(" ")[19];
    if (!ticks || !/^\d+$/.test(ticks)) return null;
    const boot = linuxBootId ??= readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return boot ? `${boot}:${ticks}` : null;
  } catch { return null; }
}

let libSystem: { sysctl: (name: ReturnType<typeof ptr>, len: number, oldp: ReturnType<typeof ptr>, oldlenp: ReturnType<typeof ptr>, newp: null, newlen: number) => number } | undefined;
function darwinIdentity(pid: number): string | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    libSystem ??= dlopen("/usr/lib/libSystem.B.dylib", {
      sysctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
    }).symbols;
    const name = new Int32Array([1, 14, 1, pid]), out = new Uint8Array(4096), size = new BigUint64Array([BigInt(out.byteLength)]);
    if (libSystem.sysctl(ptr(name), name.length, ptr(out), ptr(size), null, 0) !== 0 || Number(size[0]) < 16) return null;
    const view = new DataView(out.buffer), seconds = view.getBigInt64(0, true), micros = view.getInt32(8, true);
    return seconds > 0n && micros >= 0 && micros < 1_000_000 ? `darwin:${seconds * 1_000_000n + BigInt(micros)}` : null;
  } catch { return null; }
}

/** One canonical lock file among `paths`, undefined for none, null for two or any symlink/missing lock. */
function singleLock(paths: readonly string[]): { raw: string; lock: string } | null | undefined {
  if (paths.length === 0) return undefined;
  const locks = new Map<string, string>();
  for (const raw of paths) {
    if (!presence(raw)) return null;
    try {
      const canonical = realpathSync(raw);
      if (!presence(canonical) || basename(canonical) !== basename(raw) || !statSync(canonical).isFile()) return null;
      if (!locks.has(canonical)) locks.set(canonical, raw);
    } catch { return null; }
  }
  if (locks.size !== 1) return null;
  const [lock, raw] = locks.entries().next().value!;
  return { raw, lock };
}

export interface LockRecord { session: string; root: string; path: string; exists: boolean }

/** The transcript of a canonical presence lock; null when the lock or its transcript is redirected. */
export function recordFromLock(lock: string): LockRecord | null {
  try {
    const canonical = realpathSync(lock);
    if (!presence(canonical) || basename(canonical) !== basename(lock) || !statSync(canonical).isFile()) return null;
    const root = dirname(dirname(canonical)), session = basename(canonical, ".lock"), path = join(root, "brain", session, LOG);
    const ledger = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    if (ledger && (!ledger.isFile() || ledger.nlink !== 1n || realpathSync(path) !== path)) return null;
    return { session, root, path, exists: ledger !== undefined };
  } catch { return null; }
}

export type OwnedLock = { status: "one"; lock: string } | { status: "none" } | { status: "unknown" };

interface LinuxCached { started: string; fds: number; fd: string; raw: string; lock: string; dev: bigint; ino: bigint }
const linuxCache = new Map<number, LinuxCached>();

function verifyLinuxCached(pid: number, cached: LinuxCached): boolean {
  const before = linuxIdentity(pid);
  if (before !== cached.started) return false;
  try {
    if (statSync(`/proc/${pid}/fd`).size !== cached.fds) return false;
    const hit = linuxFdLock(pid, cached.fd);
    return Boolean(hit && hit.raw === cached.raw && hit.dev === cached.dev && hit.ino === cached.ino && linuxIdentity(pid) === before);
  } catch { return false; }
}

function linuxLock(pid: number): OwnedLock & { alive: boolean } {
  const cached = linuxCache.get(pid);
  if (cached) {
    if (verifyLinuxCached(pid, cached)) return { status: "one", lock: cached.lock, alive: true };
    linuxCache.delete(pid);
  }
  const before = linuxIdentity(pid);
  if (!before) return { status: "unknown", alive: false };
  let fds: number, found: LinuxHit[] | null;
  try {
    fds = statSync(`/proc/${pid}/fd`).size;
    found = scanLinuxFds(pid);
  } catch { return { status: "unknown", alive: linuxIdentity(pid) === before }; }
  if (found === null || linuxIdentity(pid) !== before) return { status: "unknown", alive: true };
  const one = singleLock(found.map((hit) => hit.raw));
  if (one === undefined) return { status: "none", alive: true };
  if (one === null) return { status: "unknown", alive: true };
  const hit = found.find((entry) => entry.raw === one.raw)!;
  try {
    if (statSync(`/proc/${pid}/fd`).size === fds) {
      if (linuxCache.size >= MAX_CACHE) linuxCache.clear();
      linuxCache.set(pid, { started: before, fds, fd: hit.fd, raw: hit.raw, lock: one.lock, dev: hit.dev, ino: hit.ino });
    }
  } catch { /* exited right after scan */ }
  return { status: "one", lock: one.lock, alive: true };
}

export interface DarwinHooks {
  identity?: (pid: number) => string | null;
  list?: typeof lsof;
  exclusive?: (path: string) => boolean;
  now?: () => number;
}
interface DarwinCached { started: string; lock: string; dev: bigint; ino: bigint; at: number }
const darwinCache = new Map<number, DarwinCached>();

export async function darwinLock(pid: number, hooks: DarwinHooks = {}): Promise<OwnedLock & { alive: boolean }> {
  const identity = hooks.identity ?? darwinIdentity, exclusive = hooks.exclusive ?? darwinExclusive, now = hooks.now ?? Date.now;
  const cached = darwinCache.get(pid);
  if (cached) {
    const before = identity(pid);
    let ok = before === cached.started && now() - cached.at < CACHE_TTL_MS;
    if (ok) {
      try {
        const file = statSync(cached.lock, { bigint: true });
        ok = file.isFile() && file.nlink === 1n && file.dev === cached.dev && file.ino === cached.ino && exclusive(cached.lock) && identity(pid) === before;
      } catch { ok = false; }
    }
    if (ok) return { status: "one", lock: cached.lock, alive: true };
    darwinCache.delete(pid);
  }
  const before = identity(pid);
  if (!before) return { status: "unknown", alive: false };
  const paths = await darwinLocks(pid, hooks.list ?? lsof, exclusive).catch(() => null);
  if (paths === null || identity(pid) !== before) return { status: "unknown", alive: true };
  const one = singleLock(paths);
  if (one === undefined) return { status: "none", alive: true };
  if (one === null) return { status: "unknown", alive: true };
  try {
    const file = statSync(one.lock, { bigint: true });
    if (darwinCache.size >= MAX_CACHE) darwinCache.clear();
    darwinCache.set(pid, { started: before, lock: one.lock, dev: file.dev, ino: file.ino, at: now() });
  } catch { /* disappeared right after scan */ }
  return { status: "one", lock: one.lock, alive: true };
}

/** The one session UUID named by the runtime and start arguments; disagreeing or invalid names yield null. */
export function namedSession(session: string | null, argv: readonly string[]): string | null {
  const names = new Set<string>();
  if (session !== null) names.add(session.toLowerCase());
  for (let at = 1; at < argv.length && argv[at] !== "--"; at++) {
    const arg = argv[at]!;
    if (arg === "--conversation" || arg === "-r" || arg === "--resume") names.add((argv[++at] ?? "").toLowerCase());
    else if (arg.startsWith("--conversation=")) names.add(arg.slice("--conversation=".length).toLowerCase());
    else if (arg.startsWith("--resume=")) names.add(arg.slice("--resume=".length).toLowerCase());
  }
  const [name] = names;
  return names.size === 1 && name !== undefined && UUID.test(name) ? name : null;
}

export interface WindowsFileUser { pid: number; started: bigint }
export interface WindowsAgy { pid: number; born: number; argv: readonly string[] }
export interface WindowsHooks {
  findAgy?: (processes: PaneProcesses["processes"]) => WindowsAgy | null;
  started?: (pid: number) => number | undefined;
  fileUsers?: (paths: readonly string[]) => WindowsFileUser[] | null;
  now?: () => number;
}

let rmNative: ReturnType<typeof openRestartManager> | undefined;
const openRestartManager = () => dlopen(join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "rstrtmgr.dll"), {
  RmStartSession: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.u32 },
  RmRegisterResources: { args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.u32 },
  RmGetList: { args: [FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
  RmEndSession: { args: [FFIType.u32], returns: FFIType.u32 },
});

function windowsFileUsers(paths: readonly string[]): WindowsFileUser[] | null {
  if (!paths.length) return [];
  if (paths.length > MAX_ENTRIES) return null;
  try {
    const rm = (rmNative ??= openRestartManager()).symbols, session = Buffer.alloc(4);
    if (rm.RmStartSession(session, 0, Buffer.alloc(68)) !== 0) return null;
    const handle = session.readUInt32LE(0);
    try {
      let at = 8 * paths.length;
      const files = Buffer.alloc(at + paths.reduce((bytes, path) => bytes + 2 * (path.length + 1), 0));
      for (const [index, path] of paths.entries()) {
        files.writeBigUInt64LE(BigInt(ptr(files.subarray(at))), 8 * index);
        at += files.write(`${path}\0`, at, "utf16le");
      }
      if (rm.RmRegisterResources(handle, paths.length, files, 0, null, 0, null) !== 0) return null;
      const needed = Buffer.alloc(4), count = Buffer.alloc(4), reasons = Buffer.alloc(4);
      let slots = 16, list = Buffer.alloc(RM_INFO_SIZE * slots);
      count.writeUInt32LE(slots, 0);
      let status = rm.RmGetList(handle, needed, count, list, reasons);
      for (let retry = 0; retry < 4 && status === 234; retry++) {
        const total = needed.readUInt32LE(0);
        if (total === 0 || total > MAX_ENTRIES) return null;
        list = Buffer.alloc(RM_INFO_SIZE * (slots = total));
        count.writeUInt32LE(slots, 0);
        status = rm.RmGetList(handle, needed, count, list, reasons);
      }
      if (status !== 0) return null;
      const returned = count.readUInt32LE(0);
      if (returned > slots) return null;
      const owners: WindowsFileUser[] = [];
      for (let i = 0; i < returned; i++) {
        const offset = RM_INFO_SIZE * i;
        owners.push({ pid: list.readUInt32LE(offset), started: list.readBigUInt64LE(offset + 4) });
      }
      return owners;
    } finally { rm.RmEndSession(handle); }
  } catch { return null; }
}

let kernelNative: ReturnType<typeof openKernel> | undefined;
const openKernel = () => {
  const system32 = join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32");
  return {
    kernel: dlopen(join(system32, "kernel32.dll"), {
      CreateToolhelp32Snapshot: { args: [FFIType.u32, FFIType.u32], returns: FFIType.i64 },
      Process32FirstW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
      Process32NextW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.i64 },
      GetProcessTimes: { args: [FFIType.i64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      QueryFullProcessImageNameW: { args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
      GetLastError: { args: [], returns: FFIType.u32 },
    }).symbols,
    nt: dlopen(join(system32, "ntdll.dll"), {
      NtQueryInformationProcess: { args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    }).symbols,
  };
};

function windowsArgv(commandLine: string): string[] {
  const words: string[] = [];
  for (let i = 0; i < commandLine.length;) {
    while (commandLine[i] === " " || commandLine[i] === "\t") i++;
    if (i === commandLine.length) break;
    let word = "", quoted = false;
    while (i < commandLine.length) {
      const ch = commandLine[i]!;
      if (!quoted && (ch === " " || ch === "\t")) break;
      i++;
      if (ch === "\\" && words.length > 0) {
        const start = i - 1;
        while (commandLine[i] === "\\") i++;
        const n = i - start;
        if (commandLine[i] !== '"') { word += commandLine.slice(start, i); continue; }
        word += "\\".repeat(Math.floor(n / 2));
        if (n % 2 === 1) { word += '"'; i++; }
      } else if (ch === '"') {
        if (words.length > 0 && quoted && commandLine[i] === '"') { word += '"'; i++; }
        else quoted = !quoted;
      } else word += ch;
    }
    words.push(word);
  }
  return words;
}

function windowsProcessStarted(pid: number): number | undefined {
  try {
    const { kernel: k } = (kernelNative ??= openKernel()), handle = k.OpenProcess(0x1000, 0, pid);
    if (handle === 0n) return undefined;
    try {
      const times = Buffer.alloc(32);
      return k.GetProcessTimes(handle, times, times.subarray(8), times.subarray(16), times.subarray(24)) !== 0
        ? Number(times.readBigUInt64LE(0) / 10_000n - FILETIME_EPOCH_MS) : undefined;
    } finally { k.CloseHandle(handle); }
  } catch { return undefined; }
}

function findWindowsAgy(processes: PaneProcesses["processes"]): WindowsAgy | null {
  const direct = processes.filter(({ pid, argv }) => Number.isSafeInteger(pid) && pid > 1 && isAgyName(argv[0], "win32"));
  if (direct.length > 0) {
    if (direct.length !== 1) return null;
    const born = windowsProcessStarted(direct[0]!.pid);
    return born === undefined ? null : { pid: direct[0]!.pid, born, argv: direct[0]!.argv };
  }
  const shell = processes[0]?.pid;
  if (typeof shell !== "number" || !Number.isSafeInteger(shell) || shell <= 1) return null;
  try {
    const { kernel: k, nt } = (kernelNative ??= openKernel()), snap = k.CreateToolhelp32Snapshot(0x2, 0);
    if (snap === -1n || snap === 0n) return null;
    const pairs: { pid: number; parent: number }[] = [];
    try {
      const entry = Buffer.alloc(568);
      entry.writeUInt32LE(entry.length, 0);
      for (let more = k.Process32FirstW(snap, entry) !== 0; more; more = k.Process32NextW(snap, entry) !== 0) {
        pairs.push({ pid: entry.readUInt32LE(8), parent: entry.readUInt32LE(32) });
      }
      if (k.GetLastError() !== 18) return null;
    } finally { k.CloseHandle(snap); }
    const shellBorn = windowsProcessStarted(shell), seen = new Set([shell]), found: WindowsAgy[] = [];
    const image = Buffer.alloc(32_768 * 2), imageLength = Buffer.alloc(4), line = Buffer.alloc(16 + 65_536), lineAddress = BigInt(ptr(line));
    for (let level = [shell]; level.length > 0;) {
      const next: number[] = [];
      for (const { pid, parent } of pairs) {
        if (!level.includes(parent) || seen.has(pid)) continue;
        const born = windowsProcessStarted(pid);
        if (born !== undefined && shellBorn !== undefined && born < shellBorn) continue;
        seen.add(pid);
        next.push(pid);
        const h = k.OpenProcess(0x1000, 0, pid);
        if (h === 0n) continue;
        let path: string | null = null, cmd: string | null = null;
        try {
          imageLength.writeUInt32LE(image.length / 2, 0);
          if (k.QueryFullProcessImageNameW(h, 0, image, imageLength) !== 0) path = image.toString("utf16le", 0, imageLength.readUInt32LE(0) * 2);
          if (path && isAgyName(path, "win32") && nt.NtQueryInformationProcess(h, 60, line, line.length, null) >= 0) {
            const start = Number(line.readBigUInt64LE(8) - lineAddress), length = line.readUInt16LE(0);
            if (start >= 16 && start + length <= line.length) cmd = line.toString("utf16le", start, start + length);
          }
        } finally { k.CloseHandle(h); }
        if (born !== undefined && isAgyName(path ?? undefined, "win32")) {
          const parsed = cmd ? windowsArgv(cmd) : [];
          found.push({ pid, born, argv: [path!, ...parsed.slice(1)] });
        }
      }
      level = next;
    }
    return found.length === 1 ? found[0]! : null;
  } catch { return null; }
}

interface WindowsCached { born: number; session: string; lock: string; dev: bigint; ino: bigint; at: number }
const windowsCache = new Map<number, WindowsCached>();
const startedMs = (filetime: bigint): number => Number(filetime / 10_000n - FILETIME_EPOCH_MS);

export function windowsLock(running: Pick<PaneProcesses, "processes" | "session">, home: string, hooks: WindowsHooks = {}): OwnedLock {
  const find = hooks.findAgy ?? findWindowsAgy, started = hooks.started ?? windowsProcessStarted, usersOf = hooks.fileUsers ?? windowsFileUsers, now = hooks.now ?? Date.now;
  try {
    const agy = find(running.processes), session = agy ? namedSession(running.session, agy.argv) : null;
    if (!agy || !session) return { status: "unknown" };
    const cached = windowsCache.get(agy.pid);
    if (cached && cached.born === agy.born && cached.session === session && now() - cached.at < CACHE_TTL_MS) {
      try {
        const file = statSync(cached.lock, { bigint: true });
        if (started(agy.pid) === agy.born && file.isFile() && file.nlink === 1n && file.dev === cached.dev && file.ino === cached.ino) {
          return { status: "one", lock: cached.lock };
        }
      } catch { /* fall through to rescan */ }
      windowsCache.delete(agy.pid);
    }
    const folder = realpathSync(join(home, "presence"));
    const locks = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && LOCK.test(entry.name)).map((entry) => entry.name);
    const own = locks.find((name) => name.toLowerCase() === `${session}.lock`);
    if (!own || locks.length > MAX_ENTRIES) return { status: "unknown" };
    const lock = join(folder, own), others = locks.filter((name) => name !== own).map((name) => join(folder, name));
    for (let at = 0; at < others.length; at += RM_BATCH) {
      if (usersOf(others.slice(at, at + RM_BATCH))?.every((user) => user.pid !== agy.pid) !== true) return { status: "unknown" };
    }
    if (started(agy.pid) !== agy.born || !lstatSync(lock).isFile()) return { status: "unknown" };
    // An unwritten conversation on Windows is not proven by a lock's owner.
    const record = recordFromLock(lock);
    if (!record?.exists) return { status: "unknown" };
    const users = usersOf([lock])?.filter((user) => user.pid !== process.pid);
    if (users?.length !== 1 || users[0]!.pid !== agy.pid || startedMs(users[0]!.started) !== agy.born) return { status: "unknown" };
    const file = statSync(lock, { bigint: true });
    if (windowsCache.size >= MAX_CACHE) windowsCache.clear();
    windowsCache.set(agy.pid, { born: agy.born, session, lock, dev: file.dev, ino: file.ino, at: now() });
    return { status: "one", lock };
  } catch { return { status: "unknown" }; }
}

function linuxComm(pid: number): string {
  try { return readFileSync(`/proc/${pid}/comm`, "utf8").trim(); } catch { return ""; }
}

/** The presence lock held by this pane's running Antigravity process, none where it holds none, or unknown. */
export async function ownedLock(running: Pick<PaneProcesses, "processes" | "session" | "past">, home: string): Promise<OwnedLock> {
  if (running.past || running.processes.length === 0) return { status: "unknown" };
  if (process.platform === "win32") return windowsLock(running, home);
  if (process.platform !== "linux" && process.platform !== "darwin") return { status: "unknown" };
  const locks = new Set<string>();
  let liveAgy = false;
  for (const { pid, argv } of running.processes) {
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    const one = process.platform === "linux" ? linuxLock(pid) : await darwinLock(pid);
    if (one.status === "one") locks.add(one.lock);
    else if (one.status === "unknown" && one.alive) return { status: "unknown" };
    else if (one.status === "none" && (isAgyName(argv[0]) || (process.platform === "linux" && isAgyName(linuxComm(pid))))) liveAgy = true;
  }
  if (locks.size > 1) return { status: "unknown" };
  if (locks.size === 1) return { status: "one", lock: locks.values().next().value! };
  return liveAgy ? { status: "none" } : { status: "unknown" };
}

/** Drops cached lock state (for tests). */
export function forgetPresenceCache(): void {
  linuxCache.clear();
  darwinCache.clear();
  windowsCache.clear();
}
