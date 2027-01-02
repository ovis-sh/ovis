/**
 * What an agent that somebody types in a terminal of Ovis may do without asking: as much as one that Ovis starts, once they
 * turned that on for every agent (the shared setting `skipPermissionsInTerminals`). Ovis starts an agent with the flags of its
 * saved permission, and gives a typed one the same, by a function of its name in that shell (withShellHook). No settings file
 * of an agent is written, no terminal outside Ovis knows of it, and a script runs the program itself.
 *
 * The flags are read at each call, so turning it off holds at once in every open terminal. Turning it on reaches those that are
 * opened from then on: an open one has no function. pi has no flag, and leaves its questions out by itself (approvals/pi.ts).
 */
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AGENT_PERMISSIONS, launchModeArgs, type SavedLaunchModes } from "../../../packages/protocol/launch-rules.ts";
import { writePrivateBytes } from "../platform/private-state.ts";
import { quote } from "../platform/shell-quote.ts";

/** Each is typed by the name that Ovis knows it by. */
const TYPED = ["claude", "codex", ...Object.keys(AGENT_PERMISSIONS)];
/** Whoever writes one of these has said for this time what it may do. */
const SAID = ["--permission-mode", "--permission-preset", "--approval-mode", "--sandbox", "--ask-for-approval", "--dangerously", "--allow-dangerously", "--full-auto", "--yolo", "--auto"];

const script = (dir: string): string => join(dir, "agents.sh"), flagsOf = (dir: string): string => join(dir, "agents");
export const hasTypedAgents = (dir: string): boolean => existsSync(script(dir));
/** Loaded once at the first prompt, after the person's startup files. */
export const typedAgentsInit = (dir: string): string => `if [[ \${OVIS_AGENTS_INIT-} == 1 ]]; then unset OVIS_AGENTS_INIT; [[ -r ${quote(script(dir))} ]] && builtin source ${quote(script(dir))} || :; fi`;

/**
 * For bash (also macOS's 3.2) and zsh. An alias or a function of the person's own stays as it is. Only an agent's own screen gets
 * the flags: a command of it, as `codex login`, may not take them, so a first word goes with them only as a prompt, which has a space.
 */
export function typedAgentsHook(dir: string): string {
  return [
    "__ovis_agent() {",
    "  local __ovis_name=$1 __ovis_word; shift",
    "  local -a __ovis_flags; __ovis_flags=()",
    `  if [[ $- == *i* && -t 0 && -t 1 && ( $# == 0 || \${1-} == -* || \${1-} == *[[:space:]]* ) && -r ${quote(flagsOf(dir))}/$__ovis_name ]]; then`,
    `    while IFS= read -r __ovis_word; do __ovis_flags+=("$__ovis_word"); done < ${quote(flagsOf(dir))}/"$__ovis_name"`,
    '    for __ovis_word in "$@"; do',
    `      case $__ovis_word in ${SAID.map((flag) => `${flag}*`).join("|")}|-s|-a) __ovis_flags=(); break ;; esac`,
    "    done",
    "  fi",
    '  command "$__ovis_name" ${__ovis_flags[@]+"${__ovis_flags[@]}"} "$@"',
    "}",
    "__ovis_typed() {",
    '  if [[ -n "${BASH_VERSION-}" ]]; then [[ $(builtin type -t "$1") == file ]]; else [[ $(builtin whence -w "$1") == "$1: command" ]]; fi',
    "}",
    // by eval, as an alias of that name would be put in the place of a name that is written here
    `for __ovis_each in ${TYPED.join(" ")}; do __ovis_typed "$__ovis_each" && builtin eval "function $__ovis_each { __ovis_agent $__ovis_each \\"\\$@\\"; }"; done`,
    "unset __ovis_each; unset -f __ovis_typed",
    "",
  ].join("\n");
}

/** Writes down what the terminals are to do by now, or takes it away. Taking away comes first: nothing is left that lets an agent go on unasked. */
export function keepTypedAgents(dir: string, saved: SavedLaunchModes & { readonly skipPermissionsInTerminals?: unknown }): void {
  if (process.platform === "win32") return;
  rmSync(flagsOf(dir), { recursive: true, force: true });
  if (saved.skipPermissionsInTerminals !== true) { rmSync(script(dir), { force: true }); return; }
  mkdirSync(flagsOf(dir), { recursive: true, mode: 0o700 });
  for (const kind of TYPED) {
    const flags = launchModeArgs(kind, saved);
    if (flags.length > 0) writePrivateBytes(join(flagsOf(dir), kind), Buffer.from(`${flags.join("\n")}\n`));
  }
  writePrivateBytes(script(dir), Buffer.from(typedAgentsHook(dir)));
}
