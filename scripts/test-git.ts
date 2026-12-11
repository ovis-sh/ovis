/**
 * The git a test or a QA script runs reads the tests' own global git config, never the account's or the machine's: a
 * shared VM's agent can turn on commit signing with a signer that refuses, or set hooks, and a fixture's commit then
 * fails on that VM alone. The tests' config names the fixtures' author; a fixture's own `-c user.name=` still wins.
 */
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONTENT = "[user]\n\tname = ovis test\n\temail = test@example.invalid\n";
let written: string | null = null;

function config(): string {
  if (written) return written;
  const path = join(tmpdir(), "ovis-test-gitconfig");
  // every test process shares the file: a new one replaces it whole, so no git reads it half written
  if (!existsSync(path) || readFileSync(path, "utf8") !== CONTENT) {
    const staged = `${path}.${process.pid}`;
    writeFileSync(staged, CONTENT);
    renameSync(staged, path);
  }
  return (written = path);
}

/**
 * The environment a test's git runs in. Bun.spawn and Bun.spawnSync hand a child the environment the process started
 * with, not what was set in process.env since (a preload's, or a script's own), so a git they start takes this as `env`.
 */
export function testGitEnv(base: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  return { ...base, GIT_CONFIG_GLOBAL: config(), GIT_CONFIG_NOSYSTEM: "1" };
}

/** The same in process.env, for what reads it there: Bun.$, node:child_process, and the servers a test starts with it. */
export function isolateGit(): void {
  Object.assign(process.env, testGitEnv({}));
}

/**
 * A repository with one commit, and git run in it. When git refuses the fixture, the repository is gone again and
 * git's own words are thrown, not a bare exit code.
 */
export function committedRepo(prefix: string): { repo: string; git: (...args: string[]) => ReturnType<typeof Bun.spawnSync> } {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env: testGitEnv(), stdout: "pipe", stderr: "pipe" });
  writeFileSync(join(repo, "README.md"), "fixture\n");
  for (const args of [["init", "-q", "-b", "main"], ["add", "README.md"], ["commit", "-q", "-m", "fixture"]]) {
    const ran = git(...args);
    if (ran.exitCode !== 0) {
      rmSync(repo, { recursive: true, force: true });
      throw new Error(`git ${args.join(" ")} exited ${ran.exitCode}: ${ran.stderr.toString().trim()}`);
    }
  }
  return { repo, git };
}
