import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

type SupervisorRelease = { readonly root: string; readonly port: number; readonly directory: string };

export function defaultStateDir(env: Record<string, string | undefined> = process.env, supervisor?: SupervisorRelease): string {
  const override = env["OVIS_STATE_DIR"];
  if (override) return override;
  const { next } = stateDirNames(env);
  if (supervisor) {
    const directory = resolve(supervisor.directory);
    const stateDir = resolve(directory, "../../..");
    if (basename(directory).startsWith("release-") && dirname(directory) === updateStateDir(supervisor.root, supervisor.port, stateDir)) {
      // Bun runs a script from its real path, so a release reached through a symlinked $HOME or
      // ~/.config is found under the real one here, where the launcher and the source checkout's
      // supervisor name it through the link. The launcher's name is kept (#2029).
      return sameDir(next, stateDir) ? next : stateDir;
    }
  }
  return next;
}

/**
 * The two are compared by real path, since one may be spelled through a symlink and the other not
 * (#2029). Only an absolute path with no `.` or `..` segment qualifies: the real path of
 * `<stateDir>/link/../release-x` drops the `..` first, where a process started there follows the
 * link first and runs somewhere else. The name returned is the one to check and run, so both reach
 * the directory that was compared.
 */
export function releaseIn(stateDir: string, directory: string): string | null {
  if (!isAbsolute(directory) || resolve(directory) !== directory) return null;
  try {
    const release = realpathSync(directory);
    return basename(release).startsWith("release-") && dirname(release) === realpathSync(stateDir) ? join(stateDir, basename(release)) : null;
  } catch { return null; }
}

export function stateDirNames(env: Record<string, string | undefined>): { legacy: string; next: string } {
  const config = env["XDG_CONFIG_HOME"] || join(homedir(), ".config");
  return { legacy: join(config, "herdr-web-ui"), next: join(config, "ovis") };
}

const sameDir = (left: string, right: string): boolean => {
  if (resolve(left) === resolve(right)) return true;
  try { return realpathSync(left) === realpathSync(right); } catch { return false; }
};

export function updateStateDir(root: string, port: number, stateDir = defaultStateDir()): string {
  return join(resolve(stateDir), "updates",
    createHash("sha256").update(`${resolve(root)}:${port}`).digest("hex").slice(0, 16));
}

/** A supervisor exits with this after an install: "start the supervisor of the release now active"
 * (EX_TEMPFAIL, never a crash code). */
export const HANDOVER_EXIT = 75;
