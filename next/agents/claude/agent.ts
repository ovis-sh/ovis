import { type Agent, option } from "../agent.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { background, input, press, question, suggestion, unsaid } from "./screen.ts";
import { writes } from "./writes.ts";

export const claude: Agent = {
  id: "claude", name: "Claude Code", reportedAs: ["claude-code"],
  start: ({ model, resume }) => ["claude", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  permissions: option("--permission-mode", "acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"),
  efforts: option("--effort", "low", "medium", "high", "xhigh", "max"),
  signIn: ["claude", "auth", "login"],
  question, press, input, unsaid, suggestion, background, takesAlong: true, writes, runs, models, commands, limits, aside, records, staysAtWork: true,
};
