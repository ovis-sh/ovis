import { join } from "node:path";
import type { Command, Running } from "../agent.ts";
import { files, json, listed, own, skills, upwards } from "../commands.ts";
import { homesFor } from "../homes.ts";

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

async function ofPlugins(home: string, enabled: Record<string, unknown>): Promise<Command[]> {
  const { plugins } = await json(join(home, "plugins", "installed_plugins.json"));
  return (await Promise.all(Object.entries(enabled).map(async ([id, on]) => {
    const path = (Object(plugins) as Record<string, { installPath?: unknown }[] | undefined>)[id]?.[0]?.installPath;
    if (on !== true || typeof path !== "string") return [];
    return [...await skills(join(path, "skills")), ...await files(join(path, "commands"))].map(({ name, about }) => ({ name: `${id.split("@")[0]}:${name}`, about }));
  }))).flat();
}

/** Its own commands, and the skills and command files of the person, the project and the plugins that are on. The first of a name counts, as for Claude. */
export async function commands(folder: string, processes: Running["processes"]): Promise<Command[]> {
  const home = (await homesFor({ processes }, ".claude", "CLAUDE_CONFIG_DIR"))[0]!;
  const roots = [home, ...(await upwards(folder)).map((at) => join(at, ".claude"))];
  // the nearest settings count, and somebody's own before the project's
  const settings = await Promise.all([roots[0]!, ...roots.slice(1).reverse()].flatMap((root) => ["settings.json", "settings.local.json"].map((file) => json(join(root, file)))));
  const all = (key: string): Record<string, unknown> => Object.assign({}, ...settings.map((one) => one[key])) as Record<string, unknown>;
  const off = all("skillOverrides");
  const found = (await Promise.all([
    ...roots.map((root) => skills(join(root, "skills"))), ...roots.map((root) => files(join(root, "commands"))), skills(join(home, "skills", "synced")),
  ])).flat(), inside = (commands: readonly Command[]): Command[] => commands.map((command) => ({ ...command, inside: true }));
  return listed(inside(found), own(OWN), inside(await ofPlugins(home, all("enabledPlugins")))).filter(({ name }) => off[name] !== "off");
}
