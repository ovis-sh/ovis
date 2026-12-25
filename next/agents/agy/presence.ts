import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Running } from "../agent.ts";

const LOCK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;
const LOG = join(".system_generated", "logs", "transcript_full.jsonl");
const isPresence = (path: string): boolean => basename(dirname(path)) === "presence" && LOCK.test(basename(path));
const isAgy = (name: string | undefined): boolean => name !== undefined && /(?:^|[\\/])(?:agy|antigravity)$/i.test(name);
const comm = (pid: number): string => { try { return readFileSync(`/proc/${pid}/comm`, "utf8").trim(); } catch { return ""; } };
const isAgyProcess = (pid: number, argv: readonly string[]): boolean => isAgy(argv[0]) || (argv.length === 0 && process.platform === "linux" && isAgy(comm(pid)));

function presenceDir(home: string): string {
  try { return realpathSync(join(home, "presence")); } catch {}
  try { return join(realpathSync(home), "presence"); } catch { return resolve(home, "presence"); }
}

const linuxCache = new Map<number, { fd: string; path: string; fds: number }>();

function linuxLocks(pid: number, want: string, fresh = false): string[] | null {
  const kept = linuxCache.get(pid);
  if (!fresh && kept && dirname(kept.path) === want) {
    try {
      if (statSync(`/proc/${pid}/fd`).size === kept.fds && readlinkSync(`/proc/${pid}/fd/${kept.fd}`) === kept.path) return [kept.path];
    } catch { /* moved or exited */ }
    linuxCache.delete(pid);
  }
  let names: string[], fds: number;
  try { fds = statSync(`/proc/${pid}/fd`).size; names = readdirSync(`/proc/${pid}/fd`); } catch { linuxCache.delete(pid); return null; }
  const unique = new Map<string, string>();
  for (const fd of names) {
    let path: string;
    try { path = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
    if (dirname(path) === want && LOCK.test(basename(path))) unique.set(path, fd);
  }
  if (unique.size === 1) {
    const [path, fd] = unique.entries().next().value!;
    try {
      if (statSync(`/proc/${pid}/fd`).size === fds) {
        if (linuxCache.size > 256) linuxCache.clear();
        linuxCache.set(pid, { fd, path, fds });
      }
    } catch { /* exited */ }
  } else {
    linuxCache.delete(pid);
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
const darwinPending = new Map<number, Promise<string[] | null>>();

export function darwinLocks(pid: number, fresh = false, list = lsofNames, now = Date.now): Promise<string[] | null> {
  if (!fresh) {
    const kept = darwinCache.get(pid);
    if (kept && now() - kept.at < 5_000) return Promise.resolve(kept.paths);
  }
  const running = darwinPending.get(pid);
  if (running) return running;
  const at = now();
  const pending = list(pid).then((names) => {
    if (!names) { darwinCache.delete(pid); return null; }
    const paths = [...new Set(names.filter(isPresence))];
    if (darwinCache.size > 256) darwinCache.clear();
    darwinCache.set(pid, { at, paths });
    return paths;
  }).finally(() => { if (darwinPending.get(pid) === pending) darwinPending.delete(pid); });
  darwinPending.set(pid, pending);
  return pending;
}

export type Owned = { session: string; root: string; path: string; exists: boolean } | undefined;

/** The one conversation under `home` whose presence lock this pane's agy process holds open, or undefined. */
export async function ownedLock({ processes, past }: Pick<Running, "processes" | "past">, home: string, fresh = false): Promise<Owned> {
  if (past || processes.length === 0 || (process.platform !== "linux" && process.platform !== "darwin")) return undefined;
  const want = presenceDir(home), locks = new Set<string>();
  for (const { pid, argv } of processes) {
    if (!Number.isSafeInteger(pid) || pid <= 1 || !isAgyProcess(pid, argv)) continue;
    const found = process.platform === "linux" ? linuxLocks(pid, want, fresh) : await darwinLocks(pid, fresh);
    if (!found) continue;
    for (const lock of found) if (dirname(lock) === want) locks.add(lock);
  }
  if (locks.size !== 1) return undefined;
  const session = basename(locks.values().next().value!, ".lock"), path = join(home, "brain", session, LOG);
  return { session, root: home, path, exists: existsSync(path) };
}

export function forgetPresenceCache(): void { linuxCache.clear(); darwinCache.clear(); darwinPending.clear(); }
