import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("a test's git fixture", () => {
  it("commits through committedRepo, with no env from its caller, where the account signs every commit with a signer that refuses", () => {
    const home = mkdtempSync(join(tmpdir(), "ovis-hostile-home-"));
    try {
      const signer = join(home, "refusing-signer");
      writeFileSync(signer, "#!/bin/sh\necho 'agent refused operation' >&2\nexit 1\n", { mode: 0o755 });
      // what a shared VM's agent left in the account: an author, and SSH signing through a signer that refuses
      writeFileSync(join(home, ".gitconfig"), `[user]\n\tname = account\n\temail = account@example.invalid\n\tsigningkey = ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOvisTestKeyThatNoAgentHolds\n[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = ${signer}\n`);
      // a process that starts with that account's environment, as a test or a browser script run on that VM does
      const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
      const fixture = `import { rmSync } from "node:fs"; import { committedRepo } from ${JSON.stringify(join(import.meta.dir, "test-git.ts"))};
        const { repo, git } = committedRepo("ovis-signed-"); console.log(git("log", "--format=%an %G?").stdout.toString().trim()); rmSync(repo, { recursive: true, force: true });`;
      const ran = Bun.spawnSync([process.execPath, "--no-env-file", "-e", fixture], { env: { ...environment, HOME: home, XDG_CONFIG_HOME: join(home, ".config") }, stdout: "pipe", stderr: "pipe" });
      expect({ exit: ran.exitCode, out: ran.stdout.toString().trim(), err: ran.stderr.toString().trim() }).toEqual({ exit: 0, out: "ovis test N", err: "" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
