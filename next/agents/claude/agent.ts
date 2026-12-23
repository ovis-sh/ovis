import type { Agent } from "../agent.ts";
import { input, press, question, suggestion } from "./screen.ts";

export const claude: Agent = {
  id: "claude", name: "Claude Code", reportedAs: ["claude-code"],
  start: ({ model, resume }) => ["claude", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  signIn: ["claude", "auth", "login"],
  question, press, input, suggestion,
};
