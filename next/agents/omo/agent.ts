import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question } from "./screen.ts";

/** OmO is a program of its own, or a script, or what it puts into the engine it shares with pi: herdr takes all of them for pi. */
const runs = ([program = "", script = "", ...rest]: readonly string[]): boolean =>
  [program, script].some((word) => /(?:^|[\\/])omo(?:\.(?:js|exe|cmd))?$/i.test(word)) || rest.some((word, at) => rest[at - 1] === "--extension" && /[\\/]omo-ai[\\/]/.test(word));

export const omo: Agent = {
  id: "omo", name: "OmO", builtOn: { id: "pi", runs },
  start: ({ model, resume }) => ["omo", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  question, press, input, queueKey: "alt+enter", records,
};
