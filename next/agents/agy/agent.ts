import type { Agent } from "../agent.ts";
import { limits } from "./limits.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

export const agy: Agent = {
  id: "agy", name: "Antigravity", reportedAs: ["antigravity"],
  start: ({ model, resume }) => ["agy", ...model ? ["--model", model] : [], ...resume ? ["--conversation", resume] : []],
  question, press, input, records, limits,
};
