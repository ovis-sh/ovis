import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question, queued } from "./screen.ts";

export const opencode: Agent = {
  id: "opencode", name: "OpenCode",
  start: ({ model, resume }) => ["opencode", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  question, press, input, queueKey: "ctrl+x enter", queued, stop: () => "esc esc", records,
};
