import { expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasGit } from "./git.ts";

it("takes macOS's own git for one only where the developer tools are, and asks no more once they are", () => {
  const folder = mkdtempSync(join(tmpdir(), "next-git-")), select = join(folder, "xcode-select"), asked = join(folder, "asked"), tools = join(folder, "tools");
  writeFileSync(select, `#!/bin/sh\necho "$*" >> '${asked}'\n[ -e '${tools}' ] || exit 2\n`, { mode: 0o755 });
  try {
    expect([hasGit(null, "darwin", select), hasGit("/opt/homebrew/bin/git", "darwin", select), hasGit("/usr/bin/git", "linux", select)]).toEqual([false, true, true]);
    expect(existsSync(asked)).toBe(false);
    expect([hasGit("/usr/bin/git", "darwin", select), hasGit("/usr/bin/git", "darwin", select)]).toEqual([false, false]);
    writeFileSync(tools, "");
    expect([hasGit("/usr/bin/git", "darwin", select), hasGit("/usr/bin/git", "darwin", select)]).toEqual([true, true]);
    expect(readFileSync(asked, "utf8")).toBe("-p\n-p\n-p\n");
  } finally { rmSync(folder, { recursive: true }); }
});
