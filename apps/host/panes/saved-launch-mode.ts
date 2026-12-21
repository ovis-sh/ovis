/**
 * The permission mode the person saved in Settings, on what an SDK or CLI call starts. The call's own mode stays as
 * given, and only the stored settings are read, so nothing else in a request changes the mode added here.
 */
import { AGENT_PERMISSIONS, launchModeArgs, type SavedLaunchModes } from "../../../packages/protocol/launch-rules.ts";
import { claudeOptionTakesValue } from "../agents/claude/claude-argv.ts";
import { codexOptionTakesValue } from "../herdr-core/codex-startup.ts";

/** The flags that name a mode themselves. A profile or a settings file only holds one: the saved mode's flags outrank it. */
const MODE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  claude: ["--permission-mode", "--dangerously-skip-permissions"],
  codex: ["--sandbox", "-s", "--ask-for-approval", "-a", "--approve-for-me", "--full-auto", "--yolo", "--dangerously-bypass-approvals-and-sandbox"],
};
const CODEX_MODE_CONFIG = /^\s*(["']?)(?:approval_policy|sandbox_mode)\1\s*=/u;

function modeFlags(kind: string): readonly string[] {
  const permission = Object.hasOwn(AGENT_PERMISSIONS, kind) ? AGENT_PERMISSIONS[kind]! : null;
  if (permission === null) return MODE_FLAGS[kind] ?? [];
  return [...(permission.kind === "switch" ? permission.args.filter((arg) => arg.startsWith("-")) : [permission.flag]), ...permission.also ?? []];
}

/** Whether an option takes the word after it, whatever that looks like; null where this Ovis does not know the option. */
function takesValue(kind: string, option: string): boolean | null {
  if (option.includes("=")) return false;
  if (kind === "claude") return claudeOptionTakesValue(option);
  if (kind === "codex") return codexOptionTakesValue(option);
  return option === "--continue" ? false : null;
}

/**
 * Whether the call names a mode, however its arguments are read. A flag that is another option's value, or may be one
 * behind an option not known here, names none: the saved mode is added then, and what the call holds stays behind it.
 */
function namesLaunchMode(kind: string, args: readonly string[]): boolean {
  const options = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const flags = modeFlags(kind);
  // whether this word can stand for itself, and whether it can be the value of the option before it
  let own = true, value = false;
  for (const [at, arg] of options.entries()) {
    const option = arg.startsWith("-");
    if (own && !value && option) {
      // a one-letter flag's value may follow it directly
      if (flags.some((flag) => arg === flag || arg.startsWith(flag.length === 2 ? flag : `${flag}=`))) return true;
      const config = kind !== "codex" ? undefined : arg === "-c" || arg === "--config" ? options[at + 1] : /^(?:-c=?|--config=)(.+)$/su.exec(arg)?.[1];
      if (config !== undefined && CODEX_MODE_CONFIG.test(config)) return true;
    }
    const takes: boolean | null = own && option ? takesValue(kind, arg) : false;
    [own, value] = [value || (own && takes !== true), own && takes !== false];
  }
  return false;
}

export function withSavedLaunchMode<Agent extends { kind: string; args?: string[] }>(agent: Agent, saved: SavedLaunchModes): Agent {
  const mode = launchModeArgs(agent.kind, saved);
  const given = agent.args ?? [];
  if (mode.length === 0 || namesLaunchMode(agent.kind, given)) return agent;
  // Kiro's flag follows its chat command: a call that names chat keeps one, and one that names another command is no chat
  const command = mode[0]!.startsWith("-") ? undefined : mode[0];
  const named = command !== undefined && given[0] !== undefined && !given[0].startsWith("-");
  if (named && given[0] !== command) return agent;
  return { ...agent, args: [...mode, ...(named ? given.slice(1) : given)] };
}
