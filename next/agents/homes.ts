import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import * as os from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import * as z from "zod/mini";
import type { Account, Running } from "./agent.ts";

/** The person's own folder as every program finds it, by what its surroundings say first. */
export const homedir = (): string => process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] || os.homedir();

/** Where programs keep their settings, but for those that know better. */
export const configs = (): string => process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config");

/** What tells a key from another one, and nothing of it. */
export const digestOf = (key: string): string => createHash("sha256").update(key).digest("hex");

/** What an account is known by that does not say whose it is: the place it was found in. */
export const placeOf = (service: string, place: string): string => `${service}@${digestOf(place).slice(0, 12)}`;

/** What a program wrote down as a name; null where that is empty. */
export const named = (name: string | null | undefined): string | null => name?.trim() || null;

/** One account for each key, by the names of all the places that have it: hidden in one, it is hidden in all. A place that is locked now leaves it to the next. */
export function eachKey(found: readonly (readonly [key: string, account: Account])[]): Account[] {
  const all = new Map<string, Account>();
  for (const [key, account] of found) {
    const first = all.get(key), renew = first?.renew ?? account.renew;
    all.set(key, first ? { ...first, ids: [...new Set([...first.ids, ...account.ids])], ...renew ? { renew } : {}, key: async () => { const own = await first.key(); return "none" in own ? await account.key() : own; } } : account);
  }
  return [...all.values()];
}

/** What the person's own shell calls PATH, whose files a service never read: there nvm and the like put programs. */
let shellPath: Promise<string> | undefined;
/** One that did not say it is asked again after so long. */
const RETRY_MS = 10 * 60_000;
const ofShell = (): Promise<string> => shellPath ??= askShell().then((path) => { if (!path) setTimeout(() => { shellPath = undefined; }, RETRY_MS).unref(); return path; });
async function askShell(): Promise<string> {
  let shell = process.env["SHELL"];
  try { shell ||= os.userInfo().shell ?? undefined; } catch { /* a user without an entry */ }
  if (!shell || process.platform === "win32") return "";
  try {
    // a group of its own: an interactive shell would else take the terminal this may run in
    const child = Bun.spawn([shell, "-ilc", "printf '\\n%s' ovis-path=; printenv PATH; printf '%s\\n' ovis-end"], { cwd: homedir(), stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true });
    const said = new Response(child.stdout).text(), late = Bun.sleep(5_000).then(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* it has ended */ } return ""; });
    return /\novis-path=(.*)\novis-end\n/.exec(await Promise.race([said, late]))?.[1] ?? "";
  } catch { return ""; }
}

/** Where a program of the person's is, and the surroundings that let it find what it needs itself; null where it is not on this PC. */
export async function locate(program: string, ms = 5_000): Promise<{ path: string; env: Record<string, string | undefined> } | null> {
  // also where it is found without: a script needs its `node`. A place like `node_modules/.bin` is another one in each folder
  const PATH = [process.env["PATH"], join(homedir(), ".local", "bin"), await Promise.race([ofShell(), Bun.sleep(ms).then(() => "")])].flatMap((all) => all?.split(delimiter) ?? []).filter((place) => isAbsolute(place)).join(delimiter), path = Bun.which(program, { PATH });
  return path ? { path, env: { ...process.env, PATH } } : null;
}

/** What a name in the surroundings has where a secret stands there. */
const SECRET = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS)(?:_|$)/i;

/**
 * What a program says; null where it is not there, fails or takes too long. It is given no key of the surroundings: that may be another maker's.
 */
export async function run([program, ...rest]: string[], ms = 5_000, { cwd, env, signal }: { cwd?: string; env?: Record<string, string | undefined>; signal?: AbortSignal } = {}): Promise<string | null> {
  const found = await locate(program!, ms);
  if (!found || signal?.aborted) return null;
  let end: Timer | undefined, kill = (): void => {};
  try {
    const child = Bun.spawn([found.path, ...rest], { ...cwd !== undefined && { cwd }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: ms, detached: process.platform !== "win32", env: Object.fromEntries(Object.entries({ ...found.env, ...env }).filter(([name]) => !SECRET.test(name))) }), said = new Response(child.stdout).text();
    // one that does not listen is ended all the same, with what it started: that may hold its output open
    const late = new Promise<null>((resolve) => {
      kill = () => {
        try { if (process.platform === "win32") child.kill("SIGKILL"); else process.kill(-child.pid, "SIGKILL"); } catch { /* it has ended by itself */ }
        resolve(null);
      };
      end = setTimeout(kill, ms + 1_000);
      signal?.addEventListener("abort", kill);
    });
    const text = await Promise.race([Promise.all([said, child.exited]).then(([text]) => text), late]);
    return child.exitCode === 0 ? text?.trim() ?? null : null;
  } catch { return null; } finally { clearTimeout(end); signal?.removeEventListener("abort", kill); }
}

/** The folders a program keeps an account in: its usual one, where `set` points, and `~/.claude-work` and the like, by which people have a second one. */
export async function homesOf(name: string, set: string | undefined): Promise<string[]> {
  const beside = (await readdir(homedir()).catch(() => [])).filter((folder) => folder.startsWith(`${name}-`)).sort();
  return [...new Set([join(homedir(), name), ...set ? [set] : [], ...beside.map((folder) => join(homedir(), folder))])];
}

/** What stands under `name` in the surroundings a process was started with, as Linux shows them; null where nobody may see them. */
const inEnviron = async (pid: number | string, name: string): Promise<string | null> => {
  const all = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => null);
  return all && (all.split("\0").find((one) => one.startsWith(`${name}=`))?.slice(name.length + 1) ?? "");
};

/** The folders a running process may keep what it has in, the likeliest first: the one it was given under `name`, else its usual one. All that are known where nobody may see it, as on Windows, and as Codex hides it. */
async function homesOfOne(pid: number, usual: string, name: string): Promise<string[]> {
  const own = join(homedir(), usual), likely: string[] = [];
  if (process.platform === "linux") {
    const given = await inEnviron(pid, name);
    if (given !== null) return [given || own];
    // what started it is mostly given the same
    const parent = /^.*\) \S+ (\d+)/s.exec(await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""))?.[1], same = parent && await inEnviron(parent, name);
    if (same) likely.push(same);
  } else if (process.platform === "darwin") {
    // its command stands first, and a value ends where the next name begins
    const all = await Bun.$`/bin/ps -E -ww -p ${pid} -o command=`.quiet().nothrow().text().catch(() => ""), given = new RegExp(` ${name}=(.*?)(?= \\w+=|\\s*$)`, "s").exec(all)?.[1];
    if (given || / (?:HOME|PATH)=/.test(all)) return [given || own];
  }
  return [...likely, ...await anyHome(usual, name)];
}
const anyHome = async (usual: string, name: string): Promise<string[]> => [process.env[name] || join(homedir(), usual), ...await homesOf(usual, process.env[name])];
/** They never change while the process runs, but its number may be another one's later; a pane is looked at every second. */
const kept = new Map<string, { at: number; homes: Promise<string[]> }>(), KEPT_MS = 30_000;

/**
 * The folders these processes may keep what they have in, the likeliest first: people with two accounts give the second one
 * a folder of its own by the variable `name`. `usual` is what it is called in the person's folder. What is `past` and starts
 * again is given ours.
 */
export async function homesFor({ processes, past }: { processes: Running["processes"]; past?: true | undefined }, usual: string, name: string): Promise<string[]> {
  if (past) return [process.env[name] || join(homedir(), usual)];
  const all = processes.length === 0 ? [await anyHome(usual, name)] : await Promise.all(processes.map(({ pid, argv }) => {
    const key = [name, pid, ...argv].join(" "), before = kept.get(key);
    if (before && Date.now() - before.at < KEPT_MS) return before.homes;
    if (kept.size > 1_000) kept.clear();
    const homes = homesOfOne(pid, usual, name);
    kept.set(key, { at: Date.now(), homes });
    return homes;
  }));
  return [...new Set(all.flat())];
}

/** What a program is given so that it works in the folder `home`; one that is told its usual one takes that for another. */
export const inHome = (home: string, usual: string, name: string): Record<string, string | undefined> => ({ [name]: home === join(homedir(), usual) && process.env[name] !== home ? undefined : home });

/** The file as `schema` reads it; null where it is none, or another one. */
export const readJson = async <Schema extends z.ZodMiniType>(path: string, schema: Schema): Promise<z.infer<Schema> | null> =>
  await Bun.file(path).json().then((value) => schema.safeParse(value).data ?? null, () => null);

/** The names whose reading waited for a person who never came, and since when: macOS puts up its window each time it is asked. */
const unanswered = new Map<string, number>(), AGAIN_MS = 3_600_000;

/** What macOS keeps under `name` in the login keychain; "locked" where it does not give it. */
export async function fromKeychain<Schema extends z.ZodMiniType>(name: string, schema: Schema): Promise<z.infer<Schema> | "locked" | null> {
  if (process.platform !== "darwin") return null;
  if (Date.now() - (unanswered.get(name) ?? -Infinity) < AGAIN_MS) return "locked";
  const run = Bun.spawn(["/usr/bin/security", "find-generic-password", "-s", name, "-w"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  const [text] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  if (run.signalCode) unanswered.set(name, Date.now());
  // 44: there is none of this name
  if (run.exitCode !== 0) return run.exitCode === 44 ? null : "locked";
  let kept: unknown = text.trim();
  // most keep more than the bare key
  try { kept = JSON.parse(text); } catch { /* one that does not */ }
  return schema.safeParse(kept).data ?? null;
}

/** What a signed token says of its owner, unproven: only the maker can tell whether it holds. */
export function claims(token: string): unknown {
  try { return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")); } catch { return {}; }
}
