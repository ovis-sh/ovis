import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("git in a test run", () => {
  it("commits in a fixture whatever the account's git config asks of a commit: a signer that refuses, a hook that refuses, no name", () => {
    const home = mkdtempSync(join(tmpdir(), "ovis-hostile-home-"));
    try {
      const hooks = join(home, "hooks");
      mkdirSync(hooks);
      writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      // what a shared VM's agent left in the account: SSH signing through a signer that refuses, and hooks
      const hostile = `[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = false\n[user]\n\tsigningkey = ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOvisTestKeyThatNoAgentHolds\n[core]\n\thooksPath = ${hooks}\n`;
      writeFileSync(join(home, ".gitconfig"), hostile);
      mkdirSync(join(home, ".config", "git"), { recursive: true });
      writeFileSync(join(home, ".config", "git", "config"), hostile);
      const repo = join(home, "repo");
      mkdirSync(repo);
      // the run's own identity, not one a CI runner exports
      const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(AUTHOR|COMMITTER)_/.test(name)));
      const env = { ...inherited, HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
      const git = (...args: string[]) => {
        const ran = Bun.spawnSync(["git", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
        return `${args[0]} exited ${ran.exitCode}: ${ran.stderr.toString().trim()}${ran.stdout.toString().trim()}`;
      };
      expect(git("init", "-q", "-b", "main")).toBe("init exited 0: ");
      expect(git("commit", "-q", "--allow-empty", "-m", "fixture")).toBe("commit exited 0: ");
      expect(git("log", "--format=%an <%ae>")).toBe("log exited 0: ovis test <test@example.invalid>");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
