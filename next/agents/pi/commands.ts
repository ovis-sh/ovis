import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Command } from "../agent.ts";
import { files, json, listed, own, skills, upwards } from "../commands.ts";

const home = (): string => process.env["PI_CODING_AGENT_DIR"] || join(homedir(), ".pi", "agent");

/** The skills in `roots`, each behind `skill:`, as pi and what is built on it call them. */
export const skillsOf = async (roots: readonly string[]): Promise<Command[]> =>
  (await Promise.all(roots.map((root) => skills(root, { deep: 4, named: true })))).flat().map((skill) => ({ ...skill, name: `skill:${skill.name}` }));

/** Whether somebody trusts the project, or a folder above it: without that pi leaves alone what lies there. */
async function trusted(folder: string): Promise<boolean> {
  const [said, { defaultProjectTrust }] = await Promise.all([json(join(home(), "trust.json")), json(join(home(), "settings.json"))]);
  for (let at = await realpath(folder).catch(() => folder); ; at = dirname(at)) {
    const word = said[at];
    if (typeof word === "boolean") return word;
    if (at === dirname(at)) return defaultProjectTrust === "always";
  }
}

export async function commands(folder: string): Promise<Command[]> {
  const project = await trusted(folder), flat = { deep: 1 };
  return listed(own({
    clone: "Go on with a copy of the conversation", compact: "Summarize the conversation to free context", llama: "Manage the models of llama.cpp", mcp: "Look at and manage MCP servers", model: "Choose the model", name: "Name the conversation",
    new: "Start a new conversation", resume: "Go on with an earlier conversation", thinking: "Set how much it thinks",
  }), project ? await files(join(folder, ".pi", "prompts"), flat) : [], await files(join(home(), "prompts"), flat),
  await skillsOf([...project ? [join(folder, ".pi", "skills"), ...(await upwards(folder)).map((at) => join(at, ".agents", "skills"))] : [], join(home(), "skills"), join(homedir(), ".agents", "skills")]));
}
