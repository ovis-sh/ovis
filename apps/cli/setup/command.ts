import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Places } from "./places.ts";

/** By its second line install.sh knows the command as its own, and writes its newer one over it. */
const MARK = "# ovis launcher, written by install.sh";

/** The part of install.sh's `ovis` command that runs a release, which is all that an Ovis from the app is (command.test.ts). */
const SHELL = `#!/bin/sh
${MARK}
# Runs the installed Ovis's command line (apps/cli/plugin.ts): ovis add, ovis pair, ovis status.
set -eu
# the settings and state dirs a herdr-core service gives Ovis, unless already set; the old names' dirs where only they exist
  set_core_dirs() {
    if [ -z "\${HERDR_PLUGIN_CONFIG_DIR:-}" ]; then
      HERDR_PLUGIN_CONFIG_DIR="$HOME/.config/ovis"
      [ -d "$HERDR_PLUGIN_CONFIG_DIR" ] || [ ! -d "$HOME/.config/herdr-web-ui" ] || HERDR_PLUGIN_CONFIG_DIR="$HOME/.config/herdr-web-ui"
      export HERDR_PLUGIN_CONFIG_DIR
    fi
    if [ -z "\${HERDR_PLUGIN_STATE_DIR:-}" ]; then
      HERDR_PLUGIN_STATE_DIR="$HOME/.local/state/ovis"
      [ -d "$HERDR_PLUGIN_STATE_DIR" ] || [ ! -d "$HOME/.local/state/herdr-web-ui" ] || HERDR_PLUGIN_STATE_DIR="$HOME/.local/state/herdr-web-ui"
      export HERDR_PLUGIN_STATE_DIR
    fi
  }
# the release's compiled server, as install.sh installs it: it needs no Bun. On herdr-core it gets the
# settings and state dirs its service gives it.
ovis_home="$HOME/.local/share/ovis"
if [ -x "$ovis_home/bin/ovis-server" ]; then
  if [ "$(cat "$ovis_home/runtime" 2>/dev/null || true)" = herdr-core ]; then
    set_core_dirs
  fi
  # herdr where the installer puts it, for a shell whose PATH lacks it: the plugin finds its config dir through herdr
  PATH="$PATH:$HOME/.local/bin"
  export PATH
  exec "$ovis_home/bin/ovis-server" plugin "$@"
fi
`;
/** Where the former app kept its own `ovis`, which a link or the PATH may still lead to. */
const formerCommand = (places: Places, app: string): string => join(app, "cli", places.platform === "win32" ? "ovis.cmd" : "ovis");
const GONE = 'echo "ovis: Ovis is not installed on this PC. Get it at https://ovis.sh" >&2\nexit 1\n';

export function commandText({ platform, settings, state }: Places, server = "%~dp0..\\bin"): string {
  if (platform !== "win32") return SHELL + GONE;
  // `%~dp0`: beside itself, so a user folder outside ASCII stays whole
  return ["@echo off", "setlocal", `set "HERDR_PLUGIN_CONFIG_DIR=%USERPROFILE%\\.config\\${basename(settings)}"`, `set "HERDR_PLUGIN_STATE_DIR=%USERPROFILE%\\.local\\state\\${basename(state)}"`, `"${server}\\ovis-server.exe" plugin %*`, ""].join("\r\n");
}

export const commandFile = ({ platform, home, ovis }: Places): string => platform === "win32" ? join(ovis, "cmd", "ovis.cmd") : join(home, ".local", "bin", "ovis");

function isOurs(places: Places): boolean {
  const file = commandFile(places);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const text = readFileSync(file, "utf8");
  return places.platform === "win32" ? text === commandText(places) : text.split("\n")[1] === MARK;
}

function write(file: string, text: string): void {
  const aside = `${file}.${process.pid}.new`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(aside, text);
  chmodSync(aside, 0o755);
  renameSync(aside, file);
}

/** `ovis` for a terminal. What somebody else put under that name stays; that of a former `app` leads to this Ovis from now on. */
export function writeCommand(places: Places, app?: string): void {
  if (app !== undefined && existsSync(formerCommand(places, app))) write(formerCommand(places, app), commandText(places, "%LOCALAPPDATA%\\ovis\\bin"));
  if (!lstatSync(commandFile(places), { throwIfNoEntry: false }) || isOurs(places)) write(commandFile(places), commandText(places));
}

export function removeCommand(places: Places): void { if (existsSync(commandFile(places)) && isOurs(places)) rmSync(commandFile(places)); }
