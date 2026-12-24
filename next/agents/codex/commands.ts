import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Command } from "../agent.ts";
import { folders, json, listed, own, skills, upwards } from "../commands.ts";

/** Those that do something without a screen of their own. */
const OWN = {
  btw: "Ask something aside while it works", clear: "Start a new chat", compact: "Summarize the conversation to free context", export: "Export the conversation", goal: "Set the goal of a long task",
  init: "Write an AGENTS.md for this project", model: "Choose the model and how much it thinks", plan: "Plan before it changes anything", recap: "Summarize where it stands",
  rename: "Name the chat", resume: "Go on with an earlier chat", review: "Review the changes for bugs", stop: "Stop what runs in the background",
};
const home = (): string => process.env["CODEX_HOME"] || join(homedir(), ".codex");

/** Those of a plugin have its name before theirs; of its versions the newest counts. */
async function ofPlugins(plugins: Record<string, { enabled?: unknown } | undefined>): Promise<Command[]> {
  return (await Promise.all(Object.entries(plugins).filter(([, plugin]) => plugin?.enabled === true).map(async ([id]) => {
    const [plugin = "", market = ""] = id.split("@"), version = (await folders(join(home(), "plugins", "cache", market, plugin))).at(-1);
    if (!version) return [];
    const { name } = await json(join(version, ".codex-plugin", "plugin.json"));
    return (await skills(join(version, "skills"), DEEP)).map((skill) => ({ ...skill, name: `${typeof name === "string" && name ? name : plugin}:${skill.name}` }));
  }))).flat();
}

const DEEP = { deep: 6, named: true };
/** Its own commands, and with a `$` the skills of the project, the person, the machine and the plugins that are on. */
export async function commands(folder: string): Promise<Command[]> {
  let config: any = {};
  try { config = Bun.TOML.parse(await readFile(join(home(), "config.toml"), "utf8")); } catch { /* it goes without */ }
  const off = new Set<string>((Array.isArray(config.skills?.config) ? config.skills.config : []).flatMap((one: any) => one?.enabled === false && typeof one.path === "string" ? [dirname(one.path)] : []));
  const roots = [...(await upwards(folder)).flatMap((at) => [join(at, ".agents"), join(at, ".codex")]), join(homedir(), ".agents"), home()].map((at) => join(at, "skills"));
  const found = await Promise.all([...roots, join(home(), "skills", ".system"), "/etc/codex/skills"].map((root) => skills(root, { ...DEEP, off })));
  return listed(own(OWN), [...found.flat(), ...await ofPlugins(Object(config.plugins))].map((skill) => ({ ...skill, sign: "$" as const, inside: true as const })));
}
