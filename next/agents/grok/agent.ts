import type { Agent } from "../agent.ts";
import { limits } from "./limits.ts";
import { records } from "./records.ts";
import { input, press, question, stop, suggestion } from "./screen.ts";

export const grok: Agent = {
  id: "grok", name: "Grok",
  start: ({ model, resume }) => ["grok", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  signIn: ["grok", "login"],
  // Enter keeps a message for after the turn; a second one, on the emptied line, sends it at once
  question, press, input, stop, suggestion, records, limits,
};
