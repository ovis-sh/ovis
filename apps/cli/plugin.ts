/**
 * herdr plugin lifecycle for the web UI.
 *
 * herdr's startup hooks are one-shot initialization commands, not supervised
 * daemons (https://herdr.dev/docs/plugins/), so this script owns the process:
 * `start` detaches the server and records its pid under HERDR_PLUGIN_STATE_DIR,
 * `stop` takes it down, `status` reports, `pair` prints a pairing code for another device, `phone`
 * publishes the app to the user's tailnet and prints its address as a QR code. Start is idempotent — a server that is
 * already answering on the port is left alone, which is what makes it safe as
 * both a startup hook and a hand-invoked action.
 *
 * The port is settled here, before the server is spawned: with no PORT set, a default that cannot
 * be opened gives way to the next one that can (apps/cli/plugin-port.ts), and that choice is kept
 * for later starts and for `status`, `pair` and `phone`.
 *
 * Two pieces of herdr's runtime environment have to be translated:
 * - herdr injects HERDR_SOCKET_PATH; the server reads HERDR_SOCKET. Without the
 *   mapping a named session's plugin would talk to the default socket.
 * - plugin commands inherit herdr's environment, not the user's shell, so the
 *   token and any overrides are read from `env` and `.env` in HERDR_PLUGIN_CONFIG_DIR.
 */

import { defaultStateDir } from "../host/platform/update-state.ts";
import { fleetPreview } from "../host/platform/preview.ts";
import { ROOT as SERVER_ROOT } from "../host/platform/entries.ts";
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
// No application package (node_modules) is loaded with this file: `stop` and `status` must work in a checkout whose
// install was cut off, so a server that runs from it can be stopped.
import { originOf, settledPort } from "./plugin-port.ts";
import { dispatchBareCommand, runTui } from "./plugin-tui.ts";
import { type CliContext, parseCommand } from "./plugin-cli.ts";
import { desktopCommandRecord, ENV_FILES, fileSettings, LEGACY_PLUGIN_ID, ownDir, PLUGIN_ID, pluginConfigDir, readEnvFile, renameLegacySettings } from "./plugin-settings.ts";
import { adoptLegacyEnv, logRenamed } from "../host/platform/legacy-env.ts";
import { herdrStateDir } from "./plugin-state.ts";
import { GIVEN_STATE_DIR_VARIABLE, pidIn, settleContext } from "./plugin-context.ts";
import { runPlugin } from "./plugin-commands.ts";

// a setting the shell still holds under its name from before the rename: this run reads it under its name now, and nothing it
// starts (`ovis tui`'s terminals, the server) is handed the old one; renameLegacySettings below writes it to the settings files
const startedWith = { ...process.env };
adoptLegacyEnv(process.env);
// `ovis tui` comes first: the screen needs nothing of this install's state, so it starts before the work below reads the
// state dirs or copies an old install's settings (adoptLegacyConfig).
const words = process.argv.slice(2);
const cliContext: CliContext = { tui: platform() !== "win32" };
const early = parseCommand(words, cliContext);
if (early.kind === "help" && (words[0] === "tui" || words[1] === "tui")) {
  process.stdout.write(early.text);
  process.exit(0);
}
if (early.kind === "run" && early.command === "tui") process.exit(await runTui(early.args));
if (import.meta.main) await dispatchBareCommand(words);

let desktopPort: number | null = null;
let desktopListenerIsCurrent: (() => Promise<boolean>) | undefined;
// help and the version are answered here without a server, so they work with the app closed
if (process.env["OVIS_DESKTOP_COMMAND"] === "1" && early.kind !== "help" && early.kind !== "version") {
  // The app owns its server; these commands only explain how to start or stop it.
  if (early.kind === "run" && (early.command === "start" || early.command === "stop")) {
    process.stderr.write(early.command === "start" ? "The Ovis app starts its own server: open the app.\n" : "The Ovis app stops its own server: quit the app from its menu or tray.\n");
    process.exit(1);
  }
  const record = desktopCommandRecord(process.env);
  const { desktopCommandListener } = await import("../../packages/protocol/desktop-command-listener.ts");
  const listener = record ? await desktopCommandListener(record) : null;
  if (!record || listener === null || String(listener.port) !== process.env["PORT"]) {
    process.stderr.write("ovis: open the Ovis app first, then run this again\n");
    process.exit(1);
  }
  desktopPort = listener.port;
  desktopListenerIsCurrent = async () => {
    const current = await desktopCommandListener(record);
    return current?.port === listener.port && current.identity === listener.identity;
  };
}

const CONFIG_DIR = pluginConfigDir(process.env, homedir());
adoptLegacyConfig(CONFIG_DIR);
logRenamed(renameLegacySettings(CONFIG_DIR, startedWith));
const ROOT = resolve(process.env["HERDR_PLUGIN_ROOT"] ?? SERVER_ROOT);
const DEFAULT_STATE_DIR = ownDir(join(homedir(), ".local", "state"));
const HERDR_PLUGIN_STATE = join(herdrStateDir(process.env, platform(), homedir()), "plugins");
const MANAGED_STATE_DIR = [PLUGIN_ID, LEGACY_PLUGIN_ID].map((id) => join(HERDR_PLUGIN_STATE, id)).find((dir) => existsSync(dir)) ?? join(HERDR_PLUGIN_STATE, PLUGIN_ID);
// run by hand, without herdr's HERDR_PLUGIN_STATE_DIR: a server started from a checkout keeps its
// own dir while it runs; otherwise the dir herdr gives the plugin, where its startup hook wrote
const REQUESTED_STATE_DIR = process.env["HERDR_PLUGIN_STATE_DIR"]
  ?? (pidIn(join(DEFAULT_STATE_DIR, "server.pid")) !== null || !existsSync(MANAGED_STATE_DIR) ? DEFAULT_STATE_DIR : MANAGED_STATE_DIR);
/**
 * Without it a second start found the first one's server spawned but not on its port yet, spawned
 * another and overwrote its record, and `stop` then missed the server that kept running (#1611). It
 * is kept in the dir herdr hands the plugin, not the one the record is in, which can change while a
 * start waits for its turn.
 */
const LIFECYCLE_LOCK = join(REQUESTED_STATE_DIR, "lifecycle.lock");

/**
 * herdr keeps a plugin's config dir by its id (`plugins/config/<id>`), so the settings and token
 * an install wrote under the old id are copied to the new id's dir the first time it has none.
 * The old dir stays: the plugin under the old id, still installed until the installer removes
 * it, reads it too.
 */
function adoptLegacyConfig(dir: string): void {
  if (basename(dir) !== PLUGIN_ID || ENV_FILES.some((name) => existsSync(join(dir, name)))) return;
  const legacy = join(dirname(dir), LEGACY_PLUGIN_ID);
  for (const name of ENV_FILES) {
    const from = join(legacy, name);
    if (!existsSync(from)) continue;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(from, join(dir, name));
    // the token is in there: keep the old file's owner-only mode
    chmodSync(join(dir, name), statSync(from).mode & 0o777);
  }
}

/** the settings files in the plugin's config dir: the token lives here, not in herdr's env */
const CONFIG_FILES = ENV_FILES.map((name) => join(CONFIG_DIR, name)).filter((file) => existsSync(file));
const fileVars = CONFIG_FILES.map(readEnvFile);
const shadowed = fileVars.length === 2 ? Object.keys(fileVars[0]!).filter((key) => key in fileVars[1]! && fileVars[0]![key] !== fileVars[1]![key]) : [];
// under the names now, as renameLegacySettings wrote them, or would have where a file could not be written
const env: Record<string, string | undefined> = Object.assign({}, process.env, fileSettings(fileVars, startedWith));
if (desktopPort !== null) {
  env["PORT"] = String(desktopPort);
  env["HOST"] = "127.0.0.1";
}
const givenStateDir = process.env[GIVEN_STATE_DIR_VARIABLE] ?? process.env["OVIS_STATE_DIR"] ?? "";
// resolved where the command was run: a handed-on release runs in the plugin's root. And told this process alone: a server
// or command it starts reads its own
const GIVEN_STATE_DIR = givenStateDir === "" ? "" : resolve(givenStateDir);
delete env[GIVEN_STATE_DIR_VARIABLE];
const configuredSocketValue = Object.assign({}, ...fileVars)["HERDR_SOCKET"] ?? "";
const configuredSocket = configuredSocketValue !== "";
const PATH_KEY = platform() === "win32" ? Object.keys(env).sort().find(key => key.toLowerCase() === "path") ?? "PATH" : "PATH";
const APP_STATE_DIR = defaultStateDir(env);
const PORT_FILE = join(APP_STATE_DIR, "plugin-port");
const portSet = (env["PORT"] ?? "") !== "";
const port = settledPort(env, PORT_FILE);
const host = env["HOST"] ?? "127.0.0.1";
const ipv6Loopback = env["OVIS_IPV6_LOOPBACK"] === "1";
const origin = originOf(host, port);

const machineProfile = fleetPreview(env) && env["OVIS_PROFILE"] === "machine";


settleContext({
  early, desktopPort, desktopListenerIsCurrent, CONFIG_DIR, ROOT, REQUESTED_STATE_DIR, LIFECYCLE_LOCK, CONFIG_FILES, fileVars, shadowed, env,
  GIVEN_STATE_DIR, configuredSocketValue, configuredSocket, PATH_KEY, APP_STATE_DIR, PORT_FILE, portSet, port, host, ipv6Loopback, origin,
  machineProfile, pluginFile: import.meta.filename,
});

export { runPlugin };
export { startedByThisPlugin, stop } from "./plugin-stop.ts";

if (import.meta.main) await runPlugin();
