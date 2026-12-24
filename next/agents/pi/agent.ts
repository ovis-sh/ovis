import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

/** "π - <name> - <folder>", without the name while there is none; OmO also "OmO - Running <tool>: <command>", and what it asks. */
export function topic(title: string): string | null | undefined {
  const rest = /^(?:π|OmO) - (?!Running \S+?(?::|$))(.*)$/.exec(title)?.[1], at = rest?.lastIndexOf(" - ") ?? -1;
  return rest && (at > 0 ? rest.slice(0, at) : null);
}

export const pi: Agent = {
  id: "pi", name: "pi",
  start: ({ model, resume }) => ["pi", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  question, press, input, queueKey: "alt+enter", topic, records,
};
