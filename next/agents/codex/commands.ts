import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Command } from "../agent.ts";
import { folders, json, listed, own, skills, toml, upwards } from "../commands.ts";

/** Those that do something without a screen of their own. */
const OWN = {
  btw: "Ask something aside while it works", clear: "Start a new chat", compact: "Summarize the conversation to free context", export: "Export the conversation", goal: "Set the goal of a long task",
  init: "Write an AGENTS.md for this project", model: "Choose the model and how much it thinks", plan: "Plan before it changes anything", recap: "Summarize where it stands",
  daybreak: "Turn Daybreak on or off", exit: "End Codex", ide: "Take along what is open in your editor", quit: "End Codex", raw: "Show the text plain, to copy it",
  rename: "Name the chat", resume: "Go on with an earlier chat", review: "Review the changes for bugs", stop: "Stop what runs in the background",
};
const home = (): string => process.env["CODEX_HOME"] || join(homedir(), ".codex");

/** Those of a plugin have its name before theirs; of its versions the newest that is there counts. */
async function ofPlugins(plugins: Record<string, { enabled?: unknown } | undefined>, off: ReadonlySet<string>): Promise<Command[]> {
  return (await Promise.all(Object.entries(plugins).filter(([, plugin]) => plugin?.enabled === true).map(async ([id]) => {
    const [plugin = "", market = ""] = id.split("@"), versions = await folders(join(home(), "plugins", "cache", market, plugin));
    const there = (await Promise.all(versions.map((version) => realpath(version).catch(() => null)))).findLast((version) => version !== null);
    if (!there) return [];
    const { name } = await json(join(there, ".codex-plugin", "plugin.json"));
    return (await skills(join(there, "skills"), { ...DEEP, off })).map((skill) => ({ ...skill, name: `${typeof name === "string" && name ? name : plugin}:${skill.name}` }));
  }))).flat();
}

const DEEP = { deep: 6, named: true };
/** Its own commands, and with a `$` the skills of the project, the person, the machine and the plugins that are on. */
export async function commands(folder: string): Promise<Command[]> {
  const config = await toml(join(home(), "config.toml")) as any, set: any[] = Array.isArray(config.skills?.config) ? config.skills.config : [];
  const off = new Set(await Promise.all(set.flatMap((one) => one?.enabled === false && typeof one.path === "string" ? [realpath(dirname(one.path)).catch(() => one.path as string)] : [])));
  const roots = [...(await upwards(folder)).flatMap((at) => [join(at, ".agents"), join(at, ".codex")]), join(homedir(), ".agents"), home()].map((at) => join(at, "skills"));
  const found = await Promise.all([...roots, join(home(), "skills", ".system"), "/etc/codex/skills"].map((root) => skills(root, { ...DEEP, off })));
  return listed(own(OWN), [...found.flat(), ...await ofPlugins(Object(config.plugins), off)].map((skill) => ({ ...skill, sign: "$" as const, inside: true as const })));
}
