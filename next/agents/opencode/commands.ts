import { join } from "node:path";
import type { Command } from "../agent.ts";
import { files, listed, own, skills, upwards } from "../commands.ts";
import { configs, homedir, run } from "../homes.ts";

const OWN = {
  compact: "Summarize the conversation to free context", exit: "End OpenCode", init: "Write an AGENTS.md for this project", new: "Start a new conversation",
  redo: "Take the undoing back", review: "Review the changes", undo: "Take the last message back", update: "Update OpenCode",
};
/** What came with its second version, which also has the skills behind an `@`. */
const SECOND = { cd: "Go to another folder", clear: "Empty the conversation", reload: "Read its settings anew", rename: "Name the conversation", stats: "Show what was used", terminal: "Open a terminal" };

let second: Promise<boolean> | undefined;
export async function commands(folder: string): Promise<Command[]> {
  const project = await upwards(folder), config = process.env["OPENCODE_CONFIG_DIR"] || join(configs(), "opencode"), own2 = await (second ??= run(["opencode", "--version"]).then((said) => /\bv?([2-9]|\d\d)\.\d+\.\d/.test(said ?? "")));
  const places = [...project.map((at) => join(at, ".opencode")), config], shared = [...project, homedir()].flatMap((at) => [join(at, ".agents"), join(at, ".claude")]);
  const [written, found] = await Promise.all([
    Promise.all(places.flatMap((at) => ["commands", "command"].map((kind) => files(join(at, kind), "/")))),
    Promise.all([...places.flatMap((at) => ["skills", "skill"].map((kind) => join(at, kind))), ...shared.map((at) => join(at, "skills"))].map((root) => skills(root, { deep: 4 }))),
  ]);
  return listed(own(own2 ? { ...OWN, ...SECOND } : OWN), written.flat(), found.flat().map((skill) => own2 ? { ...skill, sign: "@" as const, inside: true as const } : skill));
}
