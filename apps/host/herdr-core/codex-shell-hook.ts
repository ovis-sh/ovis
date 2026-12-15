import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { projectSafeCommand } from "../platform/entries.ts";
import { quote } from "../platform/shell-quote.ts";

/** A shell can outlive the host that gave it this hook. Recover only its UUID, never run the old hook. */
export function codexShellHost(dir: string): string | undefined {
  let fd: number | undefined;
  try {
    const folder = lstatSync(dir, { throwIfNoEntry: false });
    if (!folder) return randomUUID();
    const uid = process.getuid?.();
    if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o077) !== 0) return undefined;
    fd = openSync(join(dir, "codex.sh"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== uid || file.nlink !== 1 || (file.mode & 0o777) !== 0o600 || file.size > 16_384) return randomUUID();
    const bytes = Buffer.alloc(file.size + 1);
    if (readSync(fd, bytes) !== file.size) return randomUUID();
    const script = bytes.toString("utf8", 0, file.size);
    const [, host, previousHelper] = /OVIS_CODEX_HOST=([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}) BUN_OPTIONS= (.+) "\$__ovis_bin" "\$@"/.exec(script) ?? [];
    if (host && previousHelper && script === codexShellHook(host, previousHelper)) return host;
  } catch {}
  finally { if (fd !== undefined) closeSync(fd); }
  return randomUUID();
}

/** Loaded once at the first prompt, after the person's startup files. */
export function codexShellInit(dir: string): string {
  return `if [[ \${OVIS_CODEX_INIT-} == 1 ]]; then unset OVIS_CODEX_INIT; builtin source ${quote(join(dir, "codex.sh"))} || :; fi`;
}

/**
 * Leave aliases and functions alone. The function stays in this interactive shell, so scripts, the launcher
 * and its own Codex invocations still find the real program. Resolve it again on every call in case PATH changed.
 */
export function codexShellHook(host: string, helper = projectSafeCommand("codex-shell").map(quote).join(" ")): string {
  return [
    'if [[ -n "${BASH_VERSION-}" ]]; then',
    '  [[ $(builtin type -t codex) == file ]] || return 0',
    'elif [[ -n "${ZSH_VERSION-}" ]]; then',
    '  [[ $(builtin whence -w codex) == "codex: command" ]] || return 0',
    "else return 0",
    "fi",
    "function codex {",
    "  local __ovis_bin __ovis_launch",
    '  if [[ $- == *i* && -t 0 && -t 1 && -t 2 && ( $# == 0 || ${1-} == -* ) && ${1-} != --remote* ]]; then',
    '    if [[ -n "${BASH_VERSION-}" ]]; then __ovis_bin=$(builtin type -P codex); else __ovis_bin=$(builtin whence -p codex); fi',
    `    if __ovis_launch=$(OVIS_CODEX_HOST=${host} BUN_OPTIONS= ${helper} "$__ovis_bin" "$@" 2>/dev/null) && [[ -x "$__ovis_launch" ]]; then`,
    '      "$__ovis_launch"',
    "      return $?",
    "    fi",
    "  fi",
    '  command codex "$@"',
    "}",
    'if [[ -n "${BASH_VERSION-}" ]]; then export -n -f codex; fi',
    "",
  ].join("\n");
}
