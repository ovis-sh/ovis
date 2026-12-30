import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Running } from "../agent.ts";

/**
 * Whoever has a conversation open keeps `session_locks/<conversation>.lock` locked, with the number of its process in it: that is
 * a `devin acp` below the one in the pane, another one for each conversation it goes to. A file stays when its process has ended.
 */
const LOCK = /^([a-z\d]+(?:-[a-z\d]+)*)\.lock$/;

/** By path, the process that a file names, as long as nobody has written it since. */
const written = new Map<string, { at: number; pid: number }>();
async function locksIn(folder: string): Promise<{ id: string; pid: number; at: number }[]> {
  const names = (await readdir(folder).catch(() => [])).flatMap((name) => LOCK.exec(name)?.[1] ?? []);
  return (await Promise.all(names.map(async (id) => {
    try {
      const path = join(folder, `${id}.lock`), { mtimeMs: at, size } = await stat(path);
      let known = written.get(path);
      if (known?.at !== at) {
        if (size > 20) return [];
        if (written.size > 5_000) written.clear();
        written.set(path, known = { at, pid: Number(await readFile(path, "utf8")) });
      }
      return Number.isSafeInteger(known.pid) && known.pid > 1 ? [{ id, ...known }] : [];
    } catch { return []; }
  }))).flat();
}

const isHolder = (argv: string): boolean => /(?:^|[\\/])devin(?:\.exe)?[\0 ]acp(?:[\0 ]|$)/.test(argv);

/** The process above, of each of these that holds a conversation for another one. */
async function linuxParents(pids: readonly number[]): Promise<Map<number, number>> {
  return new Map((await Promise.all(pids.map(async (pid): Promise<[number, number][]> => {
    try {
      const [told, argv] = await Promise.all([readFile(`/proc/${pid}/stat`, "utf8"), readFile(`/proc/${pid}/cmdline`, "utf8")]), above = /^.*\) \S+ (\d+)/s.exec(told)?.[1];
      return above && isHolder(argv) ? [[pid, Number(above)]] : [];
    } catch { return []; }
  }))).flat());
}
/** What `ps -o pid=,ppid=,command=` says, a line for each that still runs. */
export const parentsIn = (ps: string): Map<number, number> => new Map(ps.split("\n").flatMap((line): [number, number][] => { const [, pid, above, argv] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []; return argv && isHolder(argv) ? [[Number(pid), Number(above)]] : []; }));
let asked: { of: string; at: number; parents: Promise<Map<number, number>> } | undefined;
/** Several panes are looked at each second, and all of them are told by one answer. */
function darwinParents(pids: readonly number[], fresh: boolean): Promise<Map<number, number>> {
  const of = pids.toSorted((a, b) => a - b).join();
  if (!fresh && asked?.of === of && Date.now() - asked.at < 2_000) return asked.parents;
  const parents = (async () => {
    const child = Bun.spawn(["/bin/ps", "-ww", "-o", "pid=,ppid=,command=", "-p", of], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3_000 });
    return parentsIn(await new Response(child.stdout).text());
  })().catch(() => new Map<number, number>());
  asked = { of, at: Date.now(), parents };
  return parents;
}

/** The conversation that these processes have open: null where they have several, undefined where nothing tells of one. */
export async function heldBy(folder: string, processes: Running["processes"], fresh = false): Promise<string | null | undefined> {
  const front = new Set(processes.map(({ pid }) => pid)), locks = front.size > 0 ? await locksIn(folder) : [], others = locks.flatMap(({ pid }) => front.has(pid) ? [] : [pid]);
  const parents = others.length === 0 ? new Map<number, number>() : process.platform === "linux" ? await linuxParents(others) : process.platform === "darwin" ? await darwinParents(others, fresh) : new Map<number, number>();
  const own = locks.filter(({ pid }) => front.has(pid) || front.has(parents.get(pid) ?? 0)).sort((a, b) => b.at - a.at);
  // one process that went from one to the next has written the last one last
  return own.some(({ pid }) => pid !== own[0]!.pid) ? null : own[0]?.id;
}
