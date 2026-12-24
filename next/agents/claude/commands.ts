import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Command } from "../agent.ts";

const home = (): string => process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude");

/** Its own, of those that do something without a screen of their own, which only its terminal shows whole. */
const OWN: Record<string, string> = {
  "batch": "Carry out a large change in parallel", "branch": "Branch the conversation", "btw": "Ask something aside while it works",
  "clear": "Start a new conversation", "code-review": "Review the changes for bugs", "compact": "Summarize the conversation to free context",
  "context": "Show what fills the context", "debug": "Look for a fault with the debug log", "deep-research": "Search the web and write a report",
  "effort": "Set how much it thinks", "export": "Export the conversation", "fast": "Turn fast mode on or off", "fork": "Go on with a copy in the background",
  "goal": "Keep working until something is so", "init": "Write a CLAUDE.md for this project", "loop": "Run a prompt again and again",
  "model": "Choose the model", "plan": "Plan before it changes anything", "recap": "Say in one line where it stands", "release-notes": "Show what is new",
  "rename": "Name the conversation", "resume": "Go on with an earlier conversation", "run": "Start the app and look at a change",
  "schedule": "Run something at a time", "security-review": "Review the changes for security", "simplify": "Tidy the changed code",
  "statusline": "Set up the status line", "verify": "Look whether a change works",
};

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
async function read(file: string, name: string): Promise<Command[]> {
  const text = await topOf(file);
  if (text === null) return [];
  let top: Record<string, unknown> = {};
  try { top = Object(Bun.YAML.parse(/^---\r?\n([^]*?)\r?\n---/.exec(text)?.[1] ?? "")) as typeof top; } catch { /* it has its name */ }
  if (/^(?:false|no|off|0)$/i.test(JSON.stringify(top["user-invocable"] ?? "").replaceAll('"', ""))) return [];
  return [{ name, about: typeof top["description"] === "string" ? top["description"].replace(/\s+/g, " ").trim().slice(0, 200) : "" }];
}

const skills = async (root: string): Promise<Command[]> =>
  (await Promise.all((await readdir(root).catch(() => [])).slice(0, FILES).map((name) => read(join(root, name, "SKILL.md"), name)))).flat();

/** `git/commit.md` is `/git:commit`. */
const files = async (root: string): Promise<Command[]> =>
  (await Promise.all((await readdir(root, { recursive: true }).catch(() => [])).filter((file) => file.endsWith(".md")).slice(0, FILES).map((file) => read(join(root, file), file.slice(0, -3).split(/[\\/]/).join(":"))))).flat();

const json = async (file: string): Promise<Record<string, unknown>> => Object(await readFile(file, "utf8").then(JSON.parse).catch(() => null)) as Record<string, unknown>;

async function ofPlugins(enabled: Record<string, unknown>): Promise<Command[]> {
  const { plugins } = await json(join(home(), "plugins", "installed_plugins.json"));
  return (await Promise.all(Object.entries(enabled).map(async ([id, on]) => {
    const path = (Object(plugins) as Record<string, { installPath?: unknown }[] | undefined>)[id]?.[0]?.installPath;
    if (on !== true || typeof path !== "string") return [];
    return [...await skills(join(path, "skills")), ...await files(join(path, "commands"))].map(({ name, about }) => ({ name: `${id.split("@")[0]}:${name}`, about }));
  }))).flat();
}

/** The folder and those above it, up to its repository or the home folder. */
async function upwards(folder: string): Promise<string[]> {
  const all: string[] = [];
  for (let at = folder; at !== homedir() && at !== dirname(at); at = dirname(at)) {
    all.push(at);
    if (await stat(join(at, ".git")).then(() => true, () => false)) break;
  }
  return all;
}

/** Its own commands, and the skills and command files of the person, the project and the plugins that are on. The first of a name counts, as for Claude. */
export async function commands(folder: string): Promise<Command[]> {
  const roots = [home(), ...(await upwards(folder)).map((at) => join(at, ".claude"))];
  // the nearest settings count, and somebody's own before the project's
  const settings = await Promise.all([roots[0]!, ...roots.slice(1).reverse()].flatMap((root) => ["settings.json", "settings.local.json"].map((file) => json(join(root, file)))));
  const all = (key: string): Record<string, unknown> => Object.assign({}, ...settings.map((one) => one[key])) as Record<string, unknown>;
  const off = all("skillOverrides");
  const found = (await Promise.all([
    ...roots.map((root) => skills(join(root, "skills"))), ...roots.map((root) => files(join(root, "commands"))), skills(join(home(), "skills", "synced")),
  ])).flat().concat(Object.entries(OWN).map(([name, about]) => ({ name, about }))).filter(({ name }) => off[name] !== "off");
  return [...new Map([...found, ...await ofPlugins(all("enabledPlugins"))].reverse().map((command) => [command.name, command])).values()].sort((a, b) => a.name.localeCompare(b.name));
}
