/**
 * Ovis's own settings files, as the plugin reads them: `env` and `.env` in its config dir. scripts/plugin.ts reads them
 * at import, and `ovis tui` reads them without that import (scripts/plugin-tui.ts).
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { adoptLegacyEnv, RENAMED } from "../server/legacy-env.ts";

/**
 * Read in this order, so `.env` wins: `env` is what this plugin read first, `.env` is what herdr's
 * plugin docs suggest, and a user who edits `.env` from those docs must not be overridden by an old `env`.
 */
export const ENV_FILES = ["env", ".env"];
export const PLUGIN_ID = "devswha.ovis";
export const LEGACY_PLUGIN_ID = "devswha.herdr-web-ui";

/** An installed launcher from before the app's first start after an upgrade has only its config directory. */
export function desktopCommandRecord(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const config = env["HERDR_PLUGIN_CONFIG_DIR"];
  return env["OVIS_DESKTOP_COMMAND_RECORD"] ?? (config && join(dirname(config), "desktop.json"));
}

/** the dir under its Ovis name, or under the name before the rename while only that one exists */
export function ownDir(parent: string): string {
  const legacy = join(parent, "herdr-web-ui");
  const next = join(parent, "ovis");
  return existsSync(next) || !existsSync(legacy) ? next : legacy;
}

/** `KEY=value` lines of one settings file */
export function readEnvFile(file: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    vars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return vars;
}

/** A shell outside herdr has no injected directory: ask herdr on that shell's PATH. */
export function pluginConfigDir(env: Record<string, string | undefined>, home: string): string {
  const explicit = env["HERDR_PLUGIN_CONFIG_DIR"];
  if (explicit !== undefined) return explicit;
  const pathName = process.platform === "win32" ? Object.keys(env).find((name) => name.toUpperCase() === "PATH") : "PATH";
  const herdr = Bun.which("herdr", { PATH: env[pathName ?? "PATH"] ?? "" });
  if (herdr !== null) {
    for (const id of [PLUGIN_ID, LEGACY_PLUGIN_ID]) {
      try {
        const result = Bun.spawnSync([herdr, "plugin", "config-dir", id], {
          env, windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000,
        });
        const dir = result.exitCode === 0 ? result.stdout.toString().trim() : "";
        if (dir !== "" && ENV_FILES.some((name) => existsSync(join(dir, name)))) return dir;
      } catch {
        break;
      }
    }
  }
  return ownDir(join(home, ".config"));
}

/** Ovis's settings files, read without copying any legacy files; a setting still under its old name reads under its new one. */
export function readPluginSettings(env: Record<string, string | undefined>, home: string): Record<string, string | undefined> {
  const dir = pluginConfigDir(env, home);
  const settings: Record<string, string | undefined> = Object.assign({}, ...ENV_FILES.map((name) => join(dir, name)).filter((file) => existsSync(file)).map(readEnvFile));
  adoptLegacyEnv(settings);
  return settings;
}

/** `file` with `text` in its place, through a file renamed over it; the old one stays as `<file>.bak`, both with its mode. */
function replaceFile(file: string, text: string): void {
  const mode = statSync(file).mode & 0o777;
  copyFileSync(file, `${file}.bak`);
  chmodSync(`${file}.bak`, mode);
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, text, { mode });
  chmodSync(next, mode);
  renameSync(next, file);
}

/**
 * Moves the settings Ovis's own files in `dir` (ENV_FILES) and the environment `env` hold under a name from before the
 * rename (server/legacy-env.ts) to their names now, once, where the new name is set nowhere: a file's line is rewritten
 * in place, and a setting found only in `env` (a shell or a service unit, which Ovis never edits) is written to `env` in
 * `dir`, so the next start has it without the old name. Returns the old names it moved; the values are never printed.
 */
export function renameLegacySettings(dir: string, env: Readonly<Record<string, string | undefined>>): string[] {
  const files = ENV_FILES.map((name) => join(dir, name)).filter((file) => existsSync(file));
  const held = files.map(readEnvFile);
  const setNow = (name: string) => env[name] !== undefined || held.some((vars) => name in vars);
  const moved: string[] = [];
  const texts = new Map<string, string>();
  files.forEach((file, index) => {
    const names = Object.keys(RENAMED).filter((legacy) => legacy in held[index]! && !setNow(RENAMED[legacy]!));
    if (names.length === 0) return;
    texts.set(file, readFileSync(file, "utf8").split("\n").map((line) => {
      const name = /^\s*([A-Za-z0-9_]+)\s*=/.exec(line)?.[1];
      return name !== undefined && names.includes(name) ? line.replace(name, RENAMED[name]!) : line;
    }).join("\n"));
    moved.push(...names);
  });
  const fromEnv = Object.keys(RENAMED).filter((legacy) => env[legacy] !== undefined && !setNow(RENAMED[legacy]!) && !held.some((vars) => legacy in vars));
  const file = join(dir, ENV_FILES[0]!);
  if (fromEnv.length > 0) {
    const text = texts.get(file) ?? (existsSync(file) ? readFileSync(file, "utf8") : null);
    const added = fromEnv.map((legacy) => `${RENAMED[legacy]}=${env[legacy]}\n`).join("");
    if (text === null) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // the token goes in here: owner-only, as the installer writes it
      writeFileSync(file, added, { mode: 0o600 });
    } else texts.set(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${added}`);
    moved.push(...fromEnv);
  }
  for (const [path, text] of texts) replaceFile(path, text);
  return moved;
}
