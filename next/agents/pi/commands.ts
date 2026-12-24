import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "../agent.ts";
import { files, listed, own, skills, upwards } from "../commands.ts";

const home = (): string => process.env["PI_CODING_AGENT_DIR"] || join(homedir(), ".pi", "agent");

/** The skills in `roots`, each behind `skill:`, as pi and what is built on it call them. */
export const skillsOf = async (roots: readonly string[]): Promise<Command[]> =>
  (await Promise.all(roots.map((root) => skills(root, { deep: 4, named: true })))).flat().map((skill) => ({ ...skill, name: `skill:${skill.name}` }));

export async function commands(folder: string): Promise<Command[]> {
  const project = await upwards(folder);
  return listed(own({
    clone: "Go on with a copy of the conversation", compact: "Summarize the conversation to free context", model: "Choose the model", name: "Name the conversation",
    new: "Start a new conversation", resume: "Go on with an earlier conversation", thinking: "Set how much it thinks",
  }), await files(join(home(), "prompts")), await files(join(folder, ".pi", "prompts")),
  await skillsOf([join(home(), "skills"), join(homedir(), ".agents", "skills"), ...project.flatMap((at) => [join(at, ".pi", "skills"), join(at, ".agents", "skills")])]));
}
