import { readFile, readlink } from "node:fs/promises";
import type { Running } from "../agent.ts";

/** A script of node or bun, or a program of its own as Homebrew has it. The host has the same (apps/host/agents/gemini-process.ts), held to this by a test. */
const GEMINI = /(?:^|[\\/])gemini(?:\.(?:js|exe|cmd))?$/i, SCRIPTS = /(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i;
const PACKAGE = /[\\/]@google[\\/]gemini-cli[\\/]/i;
export function runs([program = "", ...rest]: readonly string[]): boolean {
  if (!SCRIPTS.test(program)) return GEMINI.test(program);
  const script = rest.find((word) => !word.startsWith("-")) ?? "";
  return GEMINI.test(script) || PACKAGE.test(script);
}

/** The Gemini that has the pane: `began` in ms, to a second on macOS. */
export interface Program { pid: number; began: number; argv: readonly string[]; /** Itself, and who started it. */ tree: readonly number[] }

const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+ +\S+ +\d+ [\d:]+ \d{4})\s+(.*)$/;
/** What `ps` says of these processes, or of all. */
async function told(pids?: readonly number[]): Promise<{ pid: number; parent: number; began: number; command: string }[]> {
  const text = await Bun.$`/bin/ps ${pids ? ["-ww", "-p", pids.join()] : ["-axww"]} -o pid=,ppid=,lstart=,command=`.env({ LC_ALL: "C", TZ: "UTC" }).quiet().nothrow().text().catch(() => "");
  return text.split("\n").flatMap((line) => { const [, pid, parent, began, command] = LINE.exec(line) ?? []; return pid ? [{ pid: Number(pid), parent: Number(parent), began: Date.parse(`${began} UTC`), command: command! }] : []; });
}

/** On Linux without another program, as a pane is looked at every second: `ps` alone takes 0.2 s where thousands run. */
async function onLinux(pid: number): Promise<{ began: number; argv: string[] } | null> {
  const [stat, uptime, command] = await Promise.all([`/proc/${pid}/stat`, "/proc/uptime", `/proc/${pid}/cmdline`].map((file) => readFile(file, "utf8").catch(() => "")));
  const ticks = /^.*\) (?:\S+ ){19}(\d+)/s.exec(stat!)?.[1];
  return ticks && uptime ? { began: Date.now() - (parseFloat(uptime) - Number(ticks) / 100) * 1_000, argv: command!.split("\0").slice(0, -1) } : null;
}
const childrenOf = async (pid: number): Promise<number[]> =>
  (process.platform === "linux" ? await readFile(`/proc/${pid}/task/${pid}/children`, "utf8").catch(() => "") : await Bun.$`/usr/bin/pgrep -P ${pid}`.quiet().nothrow().text().catch(() => "")).split(/\s+/).filter(Boolean).map(Number);

/** On macOS each look asks two other programs, so what they said counts for a moment. */
const seen = new Map<number, { at: number; program: Promise<Program | null> }>(), SEEN_MS = process.platform === "linux" ? 0 : 3_000;
/** Gemini runs below the one that was started, and anew there once a folder is trusted or a setting needs that. null where nobody can tell. */
export function programOf({ processes }: Pick<Running, "processes">, fresh = false): Promise<Program | null> {
  const front = processes.find(({ argv }) => runs(argv));
  if (!front || process.platform === "win32") return Promise.resolve(null);
  const last = seen.get(front.pid);
  if (last && !fresh && Date.now() - last.at < SEEN_MS) return last.program;
  const program = (async (): Promise<Program | null> => {
    const below = await childrenOf(front.pid);
    if (process.platform === "linux") {
      for (const pid of below) { const child = await onLinux(pid); if (child && runs(child.argv)) return { pid, began: child.began, argv: front.argv, tree: [front.pid, pid] }; }
      const own = await onLinux(front.pid);
      return own && { pid: front.pid, began: own.began, argv: front.argv, tree: [front.pid] };
    }
    const all = await told([front.pid, ...below]), own = all.find(({ pid, command }) => pid !== front.pid && ofGemini(command)) ?? all.find(({ pid }) => pid === front.pid);
    return own ? { pid: own.pid, began: own.began, argv: front.argv, tree: [front.pid, own.pid] } : null;
  })().catch(() => null);
  if (seen.size > 200) seen.clear();
  seen.set(front.pid, { at: Date.now(), program });
  return program;
}

/** Nobody knows where a word of such a line ends: rather one too many, but no shell that was told to run it, as `npx` has it. */
const ofGemini = (command: string): boolean => !/^-?(?:\S*\/)?(?:ba|da|fi|k|z)?sh\s/.test(command) && (/(?:^|[\\/\s])gemini(?:\.(?:js|exe|cmd))?(?=\s|$)/i.test(command) || PACKAGE.test(command));
/** When each other Gemini began that runs now in the same folder, or may: not the ones that only started another. */
export async function others({ tree }: Program, folder: string): Promise<{ pid: number; began: number }[]> {
  let all: { pid: number; parent: number; began: number }[] = (await told()).filter(({ command }) => ofGemini(command));
  // there each word is known, the folder too, and `ps` tells no parts of a second
  if (process.platform === "linux") all = (await Promise.all(all.map(async (one) => {
    const [at, now] = await Promise.all([readlink(`/proc/${one.pid}/cwd`).catch(() => ""), onLinux(one.pid)]);
    return at === folder && now && runs(now.argv) ? [{ ...one, began: now.began }] : [];
  }))).flat();
  return all.filter(({ pid, parent }) => !tree.includes(pid) && !tree.includes(parent) && !all.some((one) => one.parent === pid)).map(({ pid, began }) => ({ pid, began }));
}
