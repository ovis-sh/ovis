import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

export const codex: Agent = {
  id: "codex", name: "Codex",
  start: ({ model, resume }) => ["codex", ...model ? ["--model", model] : [], ...resume ? ["resume", resume] : []],
  signIn: ["codex", "login"],
  question, press, input,
  records, staysAtWork: true,
  queueKey: "tab",
};
