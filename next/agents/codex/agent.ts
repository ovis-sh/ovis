import type { Agent } from "../agent.ts";
import { aside } from "./aside.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

/** Those that do something without a screen of their own. Its skills begin with `$`. */
const COMMANDS = {
  clear: "Start a new chat", compact: "Summarize the conversation to free context", export: "Export the conversation", goal: "Set the goal of a long task",
  init: "Write an AGENTS.md for this project", model: "Choose the model and how much it thinks", plan: "Plan before it changes anything", recap: "Summarize where it stands",
  rename: "Name the chat", resume: "Go on with an earlier chat", review: "Review the changes for bugs", stop: "Stop what runs in the background",
};

export const codex: Agent = {
  id: "codex", name: "Codex",
  start: ({ model, resume }) => ["codex", ...model ? ["--model", model] : [], ...resume ? ["resume", resume] : []],
  permissions: {
    readOnly: ["--sandbox", "read-only", "--ask-for-approval", "on-request"],
    auto: ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"],
    fullAccess: ["--sandbox", "danger-full-access", "--ask-for-approval", "never"],
  },
  efforts: Object.fromEntries(["low", "medium", "high", "xhigh", "max", "ultra"].map((effort) => [effort, ["-c", `model_reasoning_effort=${effort}`]])),
  signIn: ["codex", "login"],
  question, press, input,
  runs, models, limits, aside, records, staysAtWork: true,
  commands: async () => Object.entries(COMMANDS).map(([name, about]) => ({ name, about })),
  queueKey: "tab",
  // "<name> | <folder>", or the folder alone; and in turns "[ ! ] Action Required" and "[ . ] Action Required"
  topic(title) {
    if (/^\[ [!.] \] /.test(title)) return undefined;
    const at = title.lastIndexOf(" | ");
    // a person can have it leave the folder out
    return at > 0 ? title.slice(0, at) : /\s/.test(title) ? title : null;
  },
};
