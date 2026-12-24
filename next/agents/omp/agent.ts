import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

export const omp: Agent = {
  id: "omp", name: "omp", reportedAs: ["oh-my-pi"],
  start: ({ model, resume }) => ["omp", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  question, press, input, queueKey: "ctrl+q", records,
};
