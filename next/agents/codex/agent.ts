import type { Agent } from "../agent.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";
import { tells } from "./tells.ts";

export const codex: Agent = {
  id: "codex", name: "Codex",
  start: ({ model, resume }) => ["codex", ...model ? ["--model", model] : [], ...resume ? ["resume", resume] : []],
  signIn: ["codex", "login"],
  question, press, input,
  runs, models, commands, limits, aside, records, tells, staysAtWork: true,
  queueKey: "tab",
  // "<name> | <folder>", or the folder alone; and in turns "[ ! ] Action Required" and "[ . ] Action Required"
  topic(title) {
    if (/^\[ [!.] \] /.test(title)) return undefined;
    const at = title.lastIndexOf(" | ");
    // a person can have it leave the folder out
    return at > 0 ? title.slice(0, at) : /\s/.test(title) ? title : null;
  },
};
