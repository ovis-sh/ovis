import type { Agent } from "../agent.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

export const agy: Agent = {
  id: "agy", name: "Antigravity", reportedAs: ["antigravity"],
  start: ({ model, resume }) => ["agy", ...model ? ["--model", model] : [], ...resume ? ["--conversation", resume] : []],
  question, press, input, commands, aside, records, limits, models, runs,
};
