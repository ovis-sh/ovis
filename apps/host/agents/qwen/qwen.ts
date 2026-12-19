import { closeSync, constants, fstatSync, openSync, opendirSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { envEntry, processEnviron } from "../../platform/process-env.ts";
import { authorizedTranscript } from "../common/transcript-store.ts";
import type { FileIdentity } from "../common/conversation-shared.ts";

const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u;
const SIDECAR = ".runtime.json";
const SIDECAR_BYTES = 8192;
const DIRECTORY_ENTRIES = 20000;

export interface QwenBinding {
  path: string;
  file: FileIdentity;
  owner: string;
}

export interface QwenProcess {
  pid: number;
  cwd: string;
  runtime: string;
  start: string;
  namespace: number;
}

function localQwenProcess(pid: number, cwd: string): QwenProcess | null {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const root = `/proc/${pid}`;
    const env = processEnviron(pid);
    if (env === null) return null;
    const configured = envEntry(env, "QWEN_RUNTIME_DIR") ?? envEntry(env, "QWEN_HOME");
    const home = envEntry(env, "HOME");
    const runtime = configured !== null ? resolve(cwd, configured) : home === null ? null : join(home, ".qwen");
    if (runtime === null || !isAbsolute(runtime)) return null;
    const stat = readFileSync(join(root, "stat"), "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/u);
    const ticks = fields[19] ?? "";
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const namespace = readlinkSync(join(root, "ns/pid"));
    const id = /^pid:\[(\d+)\]$/u.exec(namespace)?.[1];
    if (fields[0] === "Z" || !/^\d+$/u.test(ticks) || !boot || id === undefined || namespace !== readlinkSync("/proc/self/ns/pid")) return null;
    return { pid, cwd, runtime, start: `${boot}:${ticks}`, namespace: Number(id) };
  } catch { return null; }
}

function readSidecar(path: string): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > SIDECAR_BYTES) return null;
    const buffer = Buffer.alloc(SIDECAR_BYTES + 1);
    const length = readSync(fd, buffer);
    if (length > SIDECAR_BYTES) return null;
    return JSON.parse(buffer.toString("utf8", 0, length)) as unknown;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Qwen's sidecar binds one interactive session to its PID, boot, PID namespace and work directory. */
export function qwenTranscript(process: QwenProcess): QwenBinding | null {
  const { pid, cwd, runtime, start, namespace } = process;
  let directory: ReturnType<typeof opendirSync> | undefined;
  try {
    const projects = realpathSync(join(runtime, "projects"));
    const canonicalCwd = realpathSync(cwd);
    // Qwen's sanitizeCwd replaces each non-alphanumeric character with a dash.
    const project = cwd.replace(/[^a-zA-Z0-9]/g, "-");
    const chats = realpathSync(join(projects, project, "chats"));
    const subpath = relative(projects, chats);
    if (!subpath || subpath === ".." || subpath.startsWith(`..${sep}`) || isAbsolute(subpath)) return null;
    directory = opendirSync(chats);
    let match: QwenBinding | null = null;
    let count = 0;
    for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
      if (++count > DIRECTORY_ENTRIES) return null;
      if (!entry.isFile() || !entry.name.endsWith(SIDECAR)) continue;
      const session = entry.name.slice(0, -SIDECAR.length);
      if (!SESSION_ID.test(session)) continue;
      const runtime = record(readSidecar(join(chats, entry.name)));
      if (runtime.schema_version !== 1 || runtime.pid !== pid || runtime.proc_start !== start
        || runtime.pid_ns !== namespace || runtime.session_id !== session
        || typeof runtime.work_dir !== "string" || !isAbsolute(runtime.work_dir)) continue;
      let sessionCwd: string;
      try { sessionCwd = realpathSync(runtime.work_dir); } catch { continue; }
      if (sessionCwd !== canonicalCwd) continue;
      // Count both claims even if one has no transcript yet.
      if (match !== null) return null;
      const transcript = authorizedTranscript(join(chats, `${session}.jsonl`), chats);
      if (transcript === null || transcript.path !== join(chats, `${session}.jsonl`)) return null;
      const [dev, ino] = transcript.identity.split(":");
      match = { path: transcript.path, file: { dev: BigInt(dev!), ino: BigInt(ino!) }, owner: `${pid}:${start}:${namespace}:${session}:${transcript.identity}` };
    }
    return match;
  } catch { return null; }
  finally { directory?.closeSync(); }
}

export function qwenTranscriptForProcess(pid: number, cwd: string): QwenBinding | null {
  const process = localQwenProcess(pid, cwd);
  return process === null ? null : qwenTranscript(process);
}

function visibleText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts.map(record).filter(part => part.thought !== true && typeof part.text === "string").map(part => part.text).join("").trim();
}

export function qwenPrompt(value: unknown): string | null {
  const entry = record(value);
  const message = record(entry.message);
  if (entry.type !== "user" || entry.subtype !== undefined || entry.isSidechain === true || entry.isMeta === true || message.role !== "user") return null;
  if (Array.isArray(message.parts) && message.parts.some(part => "functionResponse" in record(part))) return null;
  return visibleText(message.parts) || null;
}

export function parseQwenTranscript(text: string): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    let entry: Record<string, unknown>;
    try { entry = record(JSON.parse(line)); } catch { continue; }
    const ts = typeof entry.timestamp === "string" ? entry.timestamp : null;
    const user = qwenPrompt(entry);
    if (user !== null) {
      turns.push({ role: "user", ts, parts: [{ kind: "text", text: user }] });
      continue;
    }
    const message = record(entry.message);
    if (entry.type !== "assistant" || entry.isSidechain === true || message.role !== "model") continue;
    const answer = visibleText(message.parts);
    if (!answer) continue;
    const previous = turns.at(-1);
    if (previous?.role === "assistant") {
      previous.parts.push({ kind: "text", text: answer });
      previous.end_ts = ts ?? previous.end_ts;
    } else turns.push({ role: "assistant", ts, ...(ts === null ? {} : { end_ts: ts }), parts: [{ kind: "text", text: answer }] });
  }
  return turns;
}

export interface QwenRewinds { ends: Map<string, number>; hidden: [number, number][] }

/** A rewind appends a marker whose parent is the last record retained by Qwen. */
export function followQwenRewind(state: QwenRewinds, line: Buffer, start: number, end: number): void {
  if (!line.includes('"uuid"')) return;
  let entry: Record<string, unknown>;
  try { entry = record(JSON.parse(line.toString("utf8"))); } catch { return; }
  if (typeof entry.uuid !== "string" || entry.isSidechain === true) return;
  if (entry.type === "system" && entry.subtype === "rewind") {
    const from = entry.parentUuid === null ? 0 : typeof entry.parentUuid === "string" ? state.ends.get(entry.parentUuid) : undefined;
    if (from !== undefined && from < start) state.hidden.push([from, start]);
  }
  state.ends.set(entry.uuid, end);
}
