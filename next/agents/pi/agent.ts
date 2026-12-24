import type { Agent } from "../agent.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

export const pi: Agent = {
  id: "pi", name: "pi",
  start: ({ model, resume }) => ["pi", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  question, press, input, queueKey: "alt+enter", records, models, runs,
};
