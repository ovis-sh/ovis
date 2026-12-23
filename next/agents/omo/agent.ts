import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

/** OmO, a program of its own built on pi: herdr takes it for pi, and only its process is named `omo`. */
export const omo: Agent = {
  id: "omo", name: "OmO",
  start: ({ model, resume }) => ["omo", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  question, press, input, queueKey: "alt+enter", records,
};
