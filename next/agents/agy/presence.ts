import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Running } from "../agent.ts";

const LOCK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;
const LOG = join(".system_generated", "logs", "transcript_full.jsonl");
const isPresence = (path: string): boolean => basename(dirname(path)) === "presence" && LOCK.test(basename(path));
const isAgy = (name: string | undefined): boolean => name !== undefined && /(?:^|[\\/])(?:agy|antigravity)$/.test(name);

const linuxCache = new Map<number, { fd: string; path: string; fds: number }>();

function linuxLocks(pid: number): string[] | null {
  const kept = linuxCache.get(pid);
  if (kept) {
    try {
      if (statSync(`/proc/${pid}/fd`).size === kept.fds && readlinkSync(`/proc/${pid}/fd/${kept.fd}`) === kept.path) return [kept.path];
    } catch { /* moved or exited */ }
    linuxCache.delete(pid);
  }
  let names: string[], fds: number;
  try { fds = statSync(`/proc/${pid}/fd`).size; names = readdirSync(`/proc/${pid}/fd`); } catch { return null; }
  const unique = new Map<string, string>();
  for (const fd of names) {
    let path: string;
    try { path = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
    if (isPresence(path)) unique.set(path, fd);
  }
  if (unique.size === 1) {
    const [path, fd] = unique.entries().next().value!;
    try {
      if (statSync(`/proc/${pid}/fd`).size === fds) {
        if (linuxCache.size > 256) linuxCache.clear();
        linuxCache.set(pid, { fd, path, fds });
      }
    } catch { /* exited */ }
  }
  return [...unique.keys()];
}

async function lsofNames(pid: number): Promise<string[] | null> {
  try {
    const child = Bun.spawn(["/usr/sbin/lsof", "-nPw", "-a", "-p", String(pid), "-Fn"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3_000 });
    const text = await new Response(child.stdout).text();
    return await child.exited === 0 ? text.split("\n").flatMap((line) => line.startsWith("n") ? [line.slice(1)] : []) : null;
  } catch { return null; }
}

const darwinCache = new Map<number, { at: number; paths: string[] }>();

export async function darwinLocks(pid: number, list = lsofNames, now = Date.now): Promise<string[] | null> {
  const kept = darwinCache.get(pid);
  if (kept && now() - kept.at < 5_000) return kept.paths;
  const names = await list(pid);
  if (!names) { darwinCache.delete(pid); return null; }
  const paths = [...new Set(names.filter(isPresence))];
  if (darwinCache.size > 256) darwinCache.clear();
  darwinCache.set(pid, { at: now(), paths });
  return paths;
}

const comm = (pid: number): string => { try { return readFileSync(`/proc/${pid}/comm`, "utf8").trim(); } catch { return ""; } };

export type Owned = { session: string; root: string; path: string; exists: boolean } | "none" | undefined;

/** The one conversation whose presence lock this pane's process holds open; `"none"` when live agy holds none, undefined otherwise. */
export async function ownedLock({ processes, past }: Pick<Running, "processes" | "past">): Promise<Owned> {
  if (past || processes.length === 0 || (process.platform !== "linux" && process.platform !== "darwin")) return undefined;
  const locks = new Set<string>();
  let liveAgy = false;
  for (const { pid, argv } of processes) {
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    const found = process.platform === "linux" ? linuxLocks(pid) : await darwinLocks(pid);
    if (!found) continue;
    for (const lock of found) locks.add(lock);
    if (found.length === 0 && (isAgy(argv[0]) || (process.platform === "linux" && isAgy(comm(pid))))) liveAgy = true;
  }
  if (locks.size > 1) return undefined;
  if (locks.size === 0) return liveAgy ? "none" : undefined;
  const lock = locks.values().next().value!, root = dirname(dirname(lock)), session = basename(lock, ".lock"), path = join(root, "brain", session, LOG);
  return { session, root, path, exists: existsSync(path) };
}

export function forgetPresenceCache(): void { linuxCache.clear(); darwinCache.clear(); }
