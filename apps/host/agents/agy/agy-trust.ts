import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fastGitInfo } from "../../services/files/git-fast.ts";

/** The first version `trustedWorkspaces` was seen to work in through `--settings`; one without that option would not start. */
export const AGY_TRUST_VERSION = "1.6.6";
const SETTINGS_BYTES = 1024 * 1024;

const read = (path: string): string | null => {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size <= SETTINGS_BYTES ? readFileSync(path, "utf8").replace(/^\uFEFF/, "") : null;
  } catch { return null; }
};

/** The folders the person told agy to trust. ANTIGRAVITY_APP_DATA_DIR does not move this file (agy 1.6.6). */
function trustedFolders(home: string): readonly unknown[] {
  try {
    const settings = JSON.parse(read(join(home, ".gemini", "antigravity-cli", "settings.json")) ?? "null") as { trustedWorkspaces?: unknown } | null;
    return Array.isArray(settings?.trustedWorkspaces) ? settings.trustedWorkspaces : [];
  } catch { return []; }
}

/**
 * The main checkout of the linked worktree whose top folder is `folder`, null for any other folder. A `.git` file can name
 * any repository, one in a downloaded folder too, so the repository must name this worktree back.
 */
function mainCheckout(folder: string): string | null {
  const git = fastGitInfo(folder);
  if (git === null || git.repository.root !== folder || basename(git.commonDir) !== ".git" || dirname(git.gitDir) !== join(git.commonDir, "worktrees")) return null;
  const back = read(join(git.gitDir, "gitdir"))?.trim();
  if (!back) return null;
  try {
    return realpathSync(resolve(git.gitDir, back)) === join(folder, ".git") ? dirname(git.commonDir) : null;
  } catch { return null; }
}

/**
 * agy trusts exact paths only, so each new worktree asked again about a repository the person had trusted. The options that
 * trust the worktree `cwd` for this run, when they trusted its main checkout; null leaves agy to ask. Its settings file is
 * not written here. A call with settings of its own is left as it is.
 */
export function agyTrustArgs(args: readonly string[], cwd: string, home: string): string[] | null {
  if (args.some((arg) => /^--?settings(?:=|$)/.test(arg))) return null;
  let folder: string;
  try { folder = realpathSync(cwd); } catch { return null; }
  const main = mainCheckout(folder);
  if (main === null || !trustedFolders(home).includes(main)) return null;
  // agy may name its folder as the shell does, through a link
  return ["--settings", JSON.stringify({ trustedWorkspaces: [...new Set([cwd, folder])] })];
}

/** Whether an inline `--settings` value does nothing but trust folders, as agyTrustArgs writes it. */
export function onlyTrustsFolders(value: string): boolean {
  try {
    const settings = JSON.parse(value) as Record<string, unknown> | null;
    if (settings === null || typeof settings !== "object" || Object.keys(settings).join() !== "trustedWorkspaces") return false;
    const folders = settings["trustedWorkspaces"];
    return Array.isArray(folders) && folders.length > 0 && folders.length <= 2 && folders.every((folder) => typeof folder === "string" && isAbsolute(folder));
  } catch { return false; }
}
