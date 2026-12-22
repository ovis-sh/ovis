/**
 * Why git reads no repository in a folder, from git's own words (`gitEnvironment` keeps them English). Asked only after
 * a read failed: a repository of another account is found on disk, and then every git command in it is refused.
 */
import { git } from "../../../../packages/hc/worktrees.ts";

export const NOT_TRUSTED = { code: "repository_not_trusted", message: "git does not trust this repository: its folder belongs to another account", status: 409 } as const;

/** git's refusal of a folder that another account owns (`safe.directory`); git before 2.36 calls it unsafe */
export const saysNotTrusted = (stderr: string): boolean => /dubious ownership|unsafe repository/i.test(stderr);

/** The remotes' addresses, or git's words for having none to read; null when git itself could not be run. */
export async function remotesOf(cwd: string): Promise<{ urls: string[] } | { refusal: string } | null> {
  try {
    const listed = await git(cwd, ["remote", "-v"], { optionalLocks: true });
    return listed.ok ? { urls: listed.stdout.split("\n").flatMap((line) => line.split("\t")[1]?.replace(/ \((?:fetch|push)\).*$/, "") || []) } : { refusal: listed.stderr };
  } catch {
    return null;
  }
}

export async function repositoryNotTrusted(cwd: string): Promise<boolean> {
  const read = await remotesOf(cwd);
  return read !== null && "refusal" in read && saysNotTrusted(read.refusal);
}

/**
 * Whether a remote's address can be on GitHub: github.com, an Enterprise host named for it, or an SSH alias (a host
 * without a dot), which only gh resolves.
 */
export function mayBeGitHub(url: string): boolean {
  const host = /^(?!file:)(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:@]{2,})[:/]/i.exec(url)?.[1];
  return host !== undefined && (/github|\.ghe\.com$/i.test(host) || !host.includes("."));
}
