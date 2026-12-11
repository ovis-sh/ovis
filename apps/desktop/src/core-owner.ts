import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { coreSocket } from "../../../packages/hc/core-socket.ts";
import { processProgram, processStart } from "../../../packages/protocol/desktop-process.ts";

type Env = Record<string, string | undefined>;

/**
 * The record of the herdr-core the desktop app made: written only when the app's own `hc server start` made the core
 * (startCore; a core that already answered is not the app's), or its own `hc update --from` restarted the core it had
 * made. A core is the app's only while the live process matches it: the same pid, the start time the system gives that
 * pid (a pid given out again has another) and the program it runs. Anything else, a core the CLI, the Herdr app,
 * another Ovis or another hc build started, the app's own hc copy included, is another's: the app never updates or
 * restarts it. The uninstall scripts read the same record (apps/desktop/README.md "Removing the app").
 */
export interface CoreOwner {
  pid: number;
  /** the process's start time as processStart reads it */
  started: string;
  /** the program file it runs, as processProgram reads it */
  program: string;
  session: string;
  socket: string;
}

/** where the record is kept: `<userData>/core-owner.json` */
export const coreOwnerFile = (userData: string): string => join(userData, "core-owner.json");

export function readCoreOwner(file: string): CoreOwner | null {
  let value: unknown;
  try { value = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
  if (typeof value !== "object" || value === null) return null;
  const { pid, started, program, session, socket } = value as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof started !== "string" || typeof program !== "string" || typeof session !== "string" || typeof socket !== "string") return null;
  return { pid, started, program, session, socket };
}

/** Records core `pid` as the app's, on the session `env` names: written aside and renamed into place. False where the process cannot be read. */
export async function recordCoreOwner(file: string, pid: number, env: Env): Promise<boolean> {
  const [started, program] = await Promise.all([processStart(pid), processProgram(pid)]);
  if (started === null || program === null) return false;
  const { session, path: socket } = coreSocket({ env });
  const owner: CoreOwner = { pid, started, program, session, socket };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(owner));
  renameSync(`${file}.tmp`, file);
  return true;
}

/**
 * Whether the record names a live core on the session `env` names (and, given `pid`, that core): the same pid, start
 * time and program. No hc command is run: `hc server status` starts a core where none runs.
 */
export async function ownsCore(file: string, env: Env, pid?: number): Promise<boolean> {
  const owner = readCoreOwner(file);
  const { session, path: socket } = coreSocket({ env });
  if (owner === null || owner.session !== session || owner.socket !== socket || (pid !== undefined && pid !== owner.pid)) return false;
  const [started, program] = await Promise.all([processStart(owner.pid), processProgram(owner.pid)]);
  return started === owner.started && program === owner.program;
}
