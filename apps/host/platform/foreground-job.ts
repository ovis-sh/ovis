/**
 * The processes of a terminal's foreground job below the one herdr-core names (#3009). herdr names
 * every process of the job in front of a pane; herdr-core's `foreground` is only its first one, so a
 * launcher that runs Claude as its child, or a shell script, hides the agent. The kernel answers the
 * rest: /proc on Linux, sysctl on macOS (darwin-process.ts), in the server's own thread, starting no
 * process. Only processes below `pid` and in its process group count: what the terminal's keyboard
 * reaches. Elsewhere (Windows has no foreground job) nothing is read.
 */
import { readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { darwinArgv, darwinProcessGroup } from "./darwin-process.ts";
import { argvOf, argvWords, childrenOf } from "./linux-process.ts";

export interface JobProcess { pid: number; name: string; argv: string[] }

/**
 * past this many processes found, the Linux lookup goes no level deeper, but it ends the level it is
 * on, however wide: a terminal's foreground job, not a whole PC
 */
const JOB_MAX = 256;

const readProc = (file: string) => readFileSync(file, "utf8");

/** The command name in /proc/<pid>/stat may hold spaces and parentheses. */
function parseStat(text: string) {
  const close = text.lastIndexOf(") ");
  const fields = text.slice(close + 2).split(" ");
  return { name: text.slice(text.indexOf("(") + 1, close), state: fields[0], parent: Number(fields[1]), group: Number(fields[2]),
    session: Number(fields[3]), tty: Number(fields[4]), front: Number(fields[5]), birth: Number(fields[19]) };
}

/** hc can omit the foreground while Codex is running. A launcher can sit
 * between the terminal's shell and the leader of its foreground process group. */
export function linuxForegroundJob(shell: number, read = readProc): (JobProcess & { identity: string }) | null {
  const stat = (pid: number) => parseStat(read(`/proc/${pid}/stat`));
  if (!Number.isSafeInteger(shell) || shell <= 1) return null;
  try {
    const owner = stat(shell);
    const pid = owner.front;
    const ownsTty = (p: typeof owner) => p.state !== "Z" && p.birth === owner.birth && p.front === pid && p.tty === owner.tty && p.session === shell;
    if (!Number.isSafeInteger(pid) || pid <= 1 || !owner.tty || !(owner.birth > 0) || !ownsTty(owner)) return null;
    const child = pid === shell ? owner : stat(pid);
    const matches = (job: typeof child) => job.state !== "Z" && job.parent === child.parent && job.group === pid && job.front === pid
      && job.session === shell && job.tty === owner.tty && job.birth >= owner.birth && job.birth === child.birth && job.name === child.name;
    if (!matches(child)) return null;
    const argv = argvWords(read(`/proc/${pid}/cmdline`));
    const after = stat(pid);
    if (!argv[0] || !matches(after) || !ownsTty(pid === shell ? after : stat(shell))) return null;
    return { pid, name: child.name, argv, identity: `${shell}:${owner.birth}/${pid}:${child.birth}` };
  } catch { return null; }
}

/** The children of every thread of a Linux process (/proc/<pid>/task/<tid>/children). */
async function linuxThreadChildren(pid: number): Promise<number[]> {
  const tasks = await readdir(`/proc/${pid}/task`);
  const lists = await Promise.all(tasks.map((task) => readFile(`/proc/${pid}/task/${task}/children`, "utf8")));
  return lists.flatMap((list) => list.split(" ").filter((word) => word !== "").map(Number));
}

/**
 * A thread that ended while it was read hands its children to another thread, maybe one read already:
 * the whole process is read once more, never only the threads that answered, or a child is lost.
 */
export async function linuxChildren(pid: number): Promise<number[]> {
  return linuxThreadChildren(pid).catch(() => linuxThreadChildren(pid));
}

async function linuxStat(pid: number) {
  return parseStat(await readFile(`/proc/${pid}/stat`, "utf8"));
}

async function linuxBelow(pid: number): Promise<JobProcess[]> {
  const { group } = await linuxStat(pid);
  const found: JobProcess[] = [];
  const seen = new Set<number>([pid]);
  let level = [pid];
  while (level.length > 0 && found.length < JOB_MAX) {
    const next: number[] = [];
    for (const parent of level) {
      for (const child of await linuxChildren(parent).catch(() => [])) {
        if (seen.has(child)) continue;
        seen.add(child);
        const stat = await linuxStat(child).catch(() => null);
        if (stat === null || stat.group !== group) continue;
        const argv = argvWords(await readFile(`/proc/${child}/cmdline`, "utf8").catch(() => ""));
        found.push({ pid: child, name: stat.name, argv });
        next.push(child);
      }
    }
    level = next;
  }
  return found;
}

function darwinBelow(pid: number): JobProcess[] | null {
  const group = darwinProcessGroup(pid);
  if (group === null) return null;
  const found: JobProcess[] = [];
  let level = [pid];
  while (level.length > 0) {
    const children = group.filter((entry) => level.includes(entry.parent) && entry.pid !== pid);
    for (const child of children) found.push({ pid: child.pid, name: child.name, argv: darwinArgv(child.pid) ?? [] });
    level = children.map((child) => child.pid);
  }
  return found;
}

/**
 * The processes below `pid` in its foreground job, nearest first; null when they cannot be read
 * (`pid` gone, a platform without a foreground job), which is no proof that none runs there.
 */
export async function jobProcessesBelow(pid: number, platform: string = process.platform): Promise<JobProcess[] | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    if (platform === "linux") return await linuxBelow(pid);
    if (platform === "darwin") return darwinBelow(pid);
  } catch { /* the process ended, or its /proc entry is not ours to read */ }
  return null;
}

/** A program an agent started and gave its terminal to. */
export interface TerminalChild {
  pid: number;
  /** ticks after boot */
  birth: number;
  /** how long after the agent it started, in ms */
  after: number;
  tty: string;
  /** it has a job of its own in front: the kernel stops the agent if that reads the terminal meanwhile */
  ownJob: boolean;
}

/** An agent's launchers and the shells an editor is started through: a path of programs with one terminal is short. */
const TERMINAL_DEPTH = 12;
const statNow = (pid: number) => { try { return parseStat(readProc(`/proc/${pid}/stat`)); } catch { return null; } };
/** `/dev/tty`: whichever terminal a process has */
const OWN_TTY = 0x500;
/** Whether a process's standard input is the terminal with the number `tty` (`stat`'s), and not one a program made for itself. */
function hasInput(pid: number, tty: number): boolean {
  const input = `/proc/${pid}/fd/0`;
  // a file may be on a drive that no longer answers: only a terminal is asked for its number
  try { return /^\/dev\/(?:pts\/|tty)/u.test(readlinkSync(input)) && [tty, OWN_TTY].includes(statSync(input).rdev); } catch { return false; }
}
/** `/dev/pts/7` for the number `stat` gives that terminal */
const ptsPath = (tty: number): string => `/dev/pts/${(tty & 0xff) | (tty >>> 12 & 0xfff00)}`;
const childrenBelow = (pid: number): Iterable<number> => { try { return new Set(childrenOf(pid, "skip")); } catch { return []; } };

/**
 * Linux: the program in the terminal's foreground, below the innermost process of the agent (`owns`), whose standard input
 * is that terminal: an editor the agent opened, say. A tool server, a hook or a command of the agent's has a pipe, a
 * socket or /dev/null there, so nothing below those is looked at. null where there is none, and where /proc does not say.
 */
export function linuxTerminalChild(shell: number, owns: (process: JobProcess) => boolean): TerminalChild | null {
  if (!Number.isSafeInteger(shell) || shell <= 1) return null;
  const terminal = statNow(shell);
  if (terminal === null || !terminal.tty || !(terminal.front > 1)) return null;
  let found: TerminalChild | null = null;
  /** Goes down from `pid`, below `agent` and below what it `opened`; whether a process of the agent is there. */
  const visit = (pid: number, own: typeof terminal, agent: typeof terminal | null, opened: TerminalChild | null, depth: number): boolean => {
    const isAgent = owns({ pid, name: own.name, argv: argvOf(pid) ?? [] });
    // an agent may keep others from reading what it has open (Codex does), so its own standard input is not asked for
    if (!isAgent && pid !== shell && !hasInput(pid, terminal.tty)) return false;
    const mine = !isAgent && agent !== null && opened === null && own.group === terminal.front
      ? { pid, birth: own.birth, after: (own.birth - agent.birth) * 10, tty: ptsPath(terminal.tty), ownJob: own.group !== agent.group } : null;
    let agentBelow = false;
    for (const next of depth < TERMINAL_DEPTH ? childrenBelow(pid) : []) {
      const at = statNow(next);
      if (at !== null && at.state !== "Z" && at.tty === terminal.tty
        && visit(next, at, isAgent ? own : agent, isAgent ? null : opened ?? mine, depth + 1)) agentBelow = true;
    }
    // what an agent stands below is its launcher; of two programs the newer one
    if (mine !== null && !agentBelow && (found === null || mine.birth > found.birth)) found = mine;
    return isAgent || agentBelow;
  };
  visit(shell, terminal, null, null, 0);
  return found;
}

/**
 * Whether the terminal takes whole lines, as it does for a shell script or `cat` and for no agent that draws its own input
 * box. null where it does not say.
 */
export async function takesLines(tty: string): Promise<boolean | null> {
  try {
    const stty = Bun.spawn(["stty", "-F", tty, "-a"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: { ...process.env, LC_ALL: "C" } });
    const words = (await new Response(stty.stdout).text()).split(/[\s;]+/u);
    return words.includes("icanon") ? true : words.includes("-icanon") ? false : null;
  } catch { return null; }
}

/**
 * Linux: whether `pid`, or a program below it that has the same terminal, waits in a read of it, as nano, `less` and `cat` do:
 * what is typed goes there. The kernel's name for that wait is the one of a read from a socket too, so a program with a
 * socket is not said to. False as well for one that waits another way (vim), and where the kernel names no waits.
 */
export function readsTerminal(pid: number, tty = statNow(pid)?.tty, depth = 0): boolean {
  if (!tty || !hasInput(pid, tty)) return false;
  const proc = `/proc/${pid}`;
  try {
    if (readdirSync(`${proc}/task`).some((task) => readProc(`${proc}/task/${task}/wchan`) === "wait_woken")
      && !readdirSync(`${proc}/fd`).some((fd) => readlinkSync(`${proc}/fd/${fd}`).startsWith("socket:"))) return true;
  } catch { /* it ended, or closed a file meanwhile */ }
  return depth < TERMINAL_DEPTH && [...childrenBelow(pid)].some((child) => readsTerminal(child, tty, depth + 1));
}
