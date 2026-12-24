import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Command } from "./agent.ts";
import { homedir } from "./homes.ts";

/** Of a folder with more than these, and of a file longer than this, the rest is not read: anybody may have written them. */
const FILES = 500, TOP_BYTES = 8_192;

/** The first bytes of a plain file, which a pipe of that name is not: it would never end. */
async function topOf(path: string): Promise<string | null> {
  try {
    if (!(await stat(path)).isFile()) return null;
    await using file = await open(path);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(TOP_BYTES), 0, TOP_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } catch { return null; }
}

/** What stands at the top of a skill or a command file. */
async function read(file: string, name: string, named = false): Promise<Command[]> {
  const text = await topOf(file);
  if (text === null) return [];
  let top: Record<string, unknown> = {};
  try { top = Object(Bun.YAML.parse(/^---\r?\n([^]*?)\r?\n---/.exec(text)?.[1] ?? "")) as typeof top; } catch { /* it has its name */ }
  if (/^(?:false|no|off|0)$/i.test(JSON.stringify(top["user-invocable"] ?? "").replaceAll('"', ""))) return [];
  const own = top["name"], about = top["description"];
  return [{ name: named && typeof own === "string" && /^\S{1,100}$/.test(own) ? own : name, about: typeof about === "string" ? about.replace(/\s+/g, " ").trim().slice(0, 200) : "" }];
}

/** The skills in the folders of `root`, and in the folders of those down to `deep`; `named` by what stands at their top, else by their folder. */
export async function skills(root: string, { deep = 1, named = false, off }: { deep?: number; named?: boolean; /** Folders of those that are turned off. */ off?: ReadonlySet<string> } = {}): Promise<Command[]> {
  const all: string[] = [], seen = new Set<string>();
  let folders = [root];
  for (let depth = 0; depth < deep && folders.length > 0; depth++) {
    folders = (await Promise.all(folders.slice(0, FILES).map(async (folder) => {
      // links may lead round in a circle
      const place = await realpath(folder).catch(() => null);
      if (place === null || seen.has(place)) return [];
      seen.add(place);
      return (await readdir(folder).catch(() => [])).filter((name) => !name.startsWith(".")).map((name) => join(folder, name));
    }))).flat();
    all.push(...folders);
  }
  return (await Promise.all(all.filter((folder) => !off?.has(folder)).slice(0, 4 * FILES).map((folder) => read(join(folder, "SKILL.md"), basename(folder), named)))).flat();
}

/** The command files below `root`: `git/commit.md` is `git:commit`. */
export const files = async (root: string, between = ":"): Promise<Command[]> =>
  (await Promise.all((await readdir(root, { recursive: true }).catch(() => [])).filter((file) => file.endsWith(".md")).slice(0, FILES).map((file) => read(join(root, file), file.slice(0, -3).split(/[\\/]/).join(between))))).flat();

export const json = async (file: string): Promise<Record<string, unknown>> => Object(await readFile(file, "utf8").then(JSON.parse).catch(() => null)) as Record<string, unknown>;

/** The folder and those above it, up to its repository or the home folder. */
export async function upwards(folder: string): Promise<string[]> {
  const all: string[] = [];
  for (let at = folder; at !== homedir() && at !== dirname(at); at = dirname(at)) {
    all.push(at);
    if (await stat(join(at, ".git")).then(() => true, () => false)) break;
  }
  return all;
}

/** The folders in one, by name. */
export const folders = async (root: string): Promise<string[]> => (await readdir(root).catch(() => [])).filter((name) => !name.startsWith(".")).sort().map((name) => join(root, name));

/** What a program does itself, by name. */
export const own = (commands: Readonly<Record<string, string>>): Command[] => Object.entries(commands).map(([name, about]) => ({ name, about }));

/** By name; the first of a name counts. */
export const listed = (...commands: readonly (readonly Command[])[]): Command[] =>
  [...new Map(commands.flat().reverse().map((command) => [`${command.sign ?? "/"}${command.name}`, command])).values()].sort((a, b) => a.name.localeCompare(b.name));
