import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readConfigText } from "../../../packages/hc/config-file.ts";
import { emptyGhostty, foldGhostty, ghosttyThemeNames, parseGhosttyConfig, type GhosttyConfigRead, type GhosttyTheme, type GhosttyUnread } from "../../../packages/protocol/ghostty-config.ts";

/** A config with more files than this is not one a person wrote: the rest are not read. */
const MAX_FILES = 64;

export interface GhosttyPlaces {
  readonly env: Record<string, string | undefined>;
  readonly platform: NodeJS.Platform;
  readonly home: string;
}

const herePlaces = (): GhosttyPlaces => ({ env: process.env, platform: process.platform, home: homedir() });

const configDir = ({ env, home }: GhosttyPlaces): string => join(env["XDG_CONFIG_HOME"] || join(home, ".config"), "ghostty");

/** Where Ghostty looks for its config, in the order it loads every one there (https://ghostty.org/docs/config). */
export function ghosttyConfigFiles(places: GhosttyPlaces = herePlaces()): string[] {
  const dirs = [configDir(places), ...places.platform === "darwin" ? [join(places.home, "Library", "Application Support", "com.mitchellh.ghostty")] : []];
  return dirs.flatMap((dir) => [join(dir, "config.ghostty"), join(dir, "config")]);
}

/** The `themes` folders Ghostty looks a theme name up in: the user's, then the ones an install ships. */
function themeDirs(places: GhosttyPlaces): string[] {
  const resources = places.env["GHOSTTY_RESOURCES_DIR"];
  const installed = places.platform === "darwin"
    ? ["/Applications/Ghostty.app/Contents/Resources/ghostty", join(places.home, "Applications", "Ghostty.app", "Contents", "Resources", "ghostty")]
    : ["/usr/share/ghostty", "/usr/local/share/ghostty", join(places.home, ".local", "share", "ghostty"), "/snap/ghostty/current/share/ghostty"];
  return [configDir(places), ...resources ? [resources] : [], ...installed].map((dir) => join(dir, "themes"));
}

const expandHome = (path: string, home: string): string => path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;

const realOf = (path: string): string => {
  try { return realpathSync(path); } catch { return resolve(path); }
};

export type GhosttyConfigAnswer = GhosttyConfigRead | { missing: string[] } | { refused: string };

/**
 * The Ghostty config at `asked` (absolute, or under `~/`), else every file where Ghostty looks for one, read as Ghostty
 * reads it: each file's `config-file` includes after the file itself, relative to it, a `?` one only if it is there,
 * and a file met again not twice; then the theme it names, from an absolute path or its `themes` folders.
 */
export function readGhosttyConfig(asked: string | null, places: GhosttyPlaces = herePlaces()): GhosttyConfigAnswer {
  const roots = asked === null ? ghosttyConfigFiles(places) : [expandHome(asked.trim(), places.home)];
  if (asked !== null && !isAbsolute(roots[0]!)) return { refused: "the path has to be absolute or start with ~/" };
  const present = roots.filter((path) => existsSync(path));
  if (present.length === 0) return { missing: roots };

  const values = emptyGhostty();
  const files: string[] = [];
  const unread: GhosttyUnread[] = [];
  const seen = new Set<string>();
  const take = (path: string, kind: GhosttyUnread["kind"]): string | null => {
    const real = realOf(path);
    if (seen.has(real)) { unread.push({ kind, path, reason: "repeated" }); return null; }
    if (seen.size >= MAX_FILES) { unread.push({ kind, path, reason: "too-many" }); return null; }
    seen.add(real);
    const text = readConfigText(path);
    if (text === null) unread.push({ kind, path, reason: "unreadable" });
    else files.push(path);
    return text;
  };
  const load = (path: string, optional: boolean): void => {
    if (!existsSync(path)) {
      if (!optional) unread.push({ kind: "config-file", path, reason: "missing" });
      return;
    }
    const text = take(path, "config-file");
    if (text === null) return;
    for (const include of foldGhostty(values, parseGhosttyConfig(text))) load(resolve(dirname(path), expandHome(include.path, places.home)), include.optional);
  };
  for (const root of present) load(root, false);

  const themes: GhosttyTheme[] = [];
  const names = values.theme === undefined ? null : ghosttyThemeNames(values.theme);
  if (values.theme !== undefined && names === null) unread.push({ kind: "theme", path: values.theme, reason: "missing" });
  for (const [name, side] of names === null ? [] : "name" in names ? [[names.name, undefined] as const] : [[names.dark, "dark"] as const, [names.light, "light"] as const]) {
    const path = isAbsolute(name) ? name : /[/\\]/.test(name) ? null : themeDirs(places).map((dir) => join(dir, name)).find((candidate) => existsSync(candidate)) ?? null;
    if (path === null || !existsSync(path)) { unread.push({ kind: "theme", path: name, reason: "missing" }); continue; }
    const text = take(path, "theme");
    if (text === null) continue;
    const theme = emptyGhostty();
    foldGhostty(theme, parseGhosttyConfig(text), true);
    themes.push({ name, ...side ? { side } : {}, colors: theme.colors });
  }
  return { ...values, files, unread, themes };
}
