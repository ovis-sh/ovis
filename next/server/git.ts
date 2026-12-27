/** macOS has a file here without git as well. That one, once run, opens a window which offers to install the developer tools. */
const MAC_GIT = "/usr/bin/git";
let hasTools = false;

/** Whether this PC has git, found out without running it. */
export function hasGit(git = Bun.which("git"), platform = process.platform, select = "/usr/bin/xcode-select"): boolean {
  if (platform !== "darwin" || git !== MAC_GIT) return git !== null;
  // after a no they may be installed at any time
  return hasTools ||= Bun.spawnSync([select, "-p"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).success;
}
