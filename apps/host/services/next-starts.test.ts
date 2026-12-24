import { expect, it } from "bun:test";
import { AGENTS } from "../../../next/agents/index.ts";
import { argvOf } from "../../../next/server/work.ts";
import { AGENT_PERMISSIONS, CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CODEX_EFFORTS, CODEX_LAUNCH_MODES, launchModeArgs, PERMISSION_ON } from "../../../packages/protocol/launch-rules.ts";

const agent = (id: string) => AGENTS.find((one) => one.id === id)!;

it("starts each agent of the new screens with the words that today's settings stand for", () => {
  const modes = (id: string): readonly string[] => {
    const known = AGENT_PERMISSIONS[id];
    return id === "claude" ? CLAUDE_LAUNCH_MODES : id === "codex" ? CODEX_LAUNCH_MODES : !known ? [] : known.kind === "switch" ? [PERMISSION_ON] : known.modes;
  };
  const words = (id: string, mode: string) => launchModeArgs(id, id === "claude" ? { claudeLaunchMode: mode } : id === "codex" ? { codexLaunchMode: mode } : { agentPermissions: { [id]: mode } });
  for (const { id, permissions = {} } of AGENTS) expect([id, permissions]).toEqual([id, Object.fromEntries(modes(id).flatMap((mode) => words(id, mode).length > 0 ? [[mode, words(id, mode)]] : []))]);
  expect([Object.keys(agent("claude").efforts!), Object.keys(agent("codex").efforts!)]).toEqual([[...CLAUDE_EFFORTS], [...CODEX_EFFORTS]]);
});

it("puts what was chosen before the conversation, and takes no word it does not know", () => {
  expect(argvOf({ agent: "claude", permission: "plan", model: "opus[1m]", effort: "high" })).toEqual(["claude", "--permission-mode", "plan", "--effort", "high", "--model", "opus[1m]"]);
  expect(argvOf({ agent: "codex", permission: "readOnly", resume: "a2" })).toEqual(["codex", "--sandbox", "read-only", "--ask-for-approval", "on-request", "resume", "a2"]);
  for (const start of [{ permission: "fullAccess" }, { effort: "ultra" }, { permission: "constructor" }]) expect(() => argvOf({ agent: "claude", ...start })).toThrow("cannot be started with");
});
