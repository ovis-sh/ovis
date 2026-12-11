/**
 * Which herdr-core is the desktop app's own (README.md "Which core is the app's"): the one its own `hc server start`
 * created (children.ts startCore), recorded in `<userData>/core-owner.json` as that process instance. A core that
 * already answered when the app started it is never recorded, even one run from the app's copy of hc: nothing tells
 * the app's start from another client's then. A live core is the app's only while it is still that instance: the
 * same pid, start time and program, on the recorded session and socket (on Linux, listening on that socket too).
 * Anything missing, unparsable, stale or different names no core.
 */
import { readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { processStart, runProcess, windowsProcessQuery } from "../../../packages/protocol/desktop-process.ts";

export const CORE_OWNER_FILE = "core-owner.json";

export interface CoreOwner {
  version: 1;
  pid: number;
  /** when the process started: field 22 of /proc/<pid>/stat on Linux, its creation time (UTC, ISO 8601) on Windows, `ps -o lstart=` on macOS */
  start: string;
  /** the program it runs from, links resolved: the app's copy of hc */
  program: string;
  session: string;
  socket: string;
}

/** the core the app would own: its copy of hc, its hc session, and the socket hc works out for that session */
export interface CoreIdentity {
  program: string;
  session: string;
  socket: string;
}

interface ProcessFacts {
  start: string;
  program: string;
}

/**
 * The pid of the core `hc server start` printed (its status, as JSON), when that call created it: the core's uptime
 * fits inside the call's `elapsedMs`. Null for a core that already ran, and for output that names none.
 */
export function createdCore(output: string, elapsedMs: number): number | null {
  for (const line of output.trim().split("\n").reverse()) {
    let status: unknown;
    try {
      status = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof status !== "object" || status === null) continue;
    const { pid, uptime_ms: uptime } = status as Record<string, unknown>;
    return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && typeof uptime === "number" && uptime >= 0 && uptime <= elapsedMs ? pid : null;
  }
  return null;
}

/** Writes the record of core `pid`, which the app's own start just created; nothing when that process does not run from `identity.program`. */
export async function recordOwnCore(file: string, pid: number, identity: CoreIdentity): Promise<void> {
  const program = resolved(identity.program);
  const now = await processFacts(pid);
  if (program === null || now === null || now.program !== program) return;
  const owner: CoreOwner = { version: 1, pid, start: now.start, program, session: identity.session, socket: identity.socket };
  writeFileSync(`${file}.tmp`, JSON.stringify(owner), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function readCoreOwner(file: string): CoreOwner | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { version, pid, start, program, session, socket } = value as Record<string, unknown>;
  const text = (field: unknown): field is string => typeof field === "string" && field !== "";
  if (version !== 1 || typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  return text(start) && text(program) && text(session) && text(socket) ? { version, pid, start, program, session, socket } : null;
}

/** The record in `file` while the live process it names is still the app's core for `expected`, else null. */
export async function ownsCore(file: string, expected: CoreIdentity): Promise<CoreOwner | null> {
  const owner = readCoreOwner(file);
  if (owner === null || owner.session !== expected.session || owner.socket !== expected.socket || owner.program !== resolved(expected.program)) return null;
  const now = await processFacts(owner.pid);
  if (now === null || now.start !== owner.start || now.program !== owner.program) return null;
  return process.platform !== "linux" || listensOn(owner.pid, owner.socket) ? owner : null;
}

function resolved(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** what process `pid` is now, or null when it is gone or cannot be read */
async function processFacts(pid: number): Promise<ProcessFacts | null> {
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "latin1");
      // the second field, the name in parentheses, may hold spaces and parentheses itself
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      return start ? { start, program: readlinkSync(`/proc/${pid}/exe`) } : null;
    } catch {
      return null;
    }
  }
  const [start, program] = await Promise.all([processStart(pid), processProgram(pid)]);
  return start !== null && program !== null ? { start, program } : null;
}

async function processProgram(pid: number): Promise<string | null> {
  const windows = process.platform === "win32";
  const [command, args] = windows ? windowsProcessQuery(pid, "program") : ["ps", ["-o", "comm=", "-p", String(pid)]];
  const { code, output } = await runProcess(command, args, { ...process.env, LC_ALL: "C" }, null, windows ? 15_000 : 5_000);
  return code === 0 && output.trim() !== "" ? output.trim() : null;
}

/** whether `pid` holds the listening unix socket bound at `socket` (/proc/net/unix, then the process's descriptors) */
function listensOn(pid: number, socket: string): boolean {
  const inodes = new Set<string>();
  try {
    for (const line of readFileSync("/proc/net/unix", "latin1").split("\n").slice(1)) {
      // Num: RefCount Protocol Flags Type St Inode Path; Flags 00010000 (__SO_ACCEPTCON) is a listening socket
      const row = /^\s*[0-9A-Fa-f]+: \S+ \S+ (\S+) \S+ \S+ (\d+) (.+)$/.exec(line);
      if (row?.[1] === "00010000" && row[3] === socket) inodes.add(row[2]!);
    }
    return inodes.size > 0 && readdirSync(`/proc/${pid}/fd`).some((fd) => {
      try {
        const target = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
        return target !== null && inodes.has(target[1]!);
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}
