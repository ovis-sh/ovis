import { expect, it } from "bun:test";

import { gitBranchName } from "./worktreeName.ts";

it("tells the names git refuses for a branch (git check-ref-format --branch) from those it takes", () => {
  for (const name of ["feat/dark-mode", "fix_1.2", "기능/검색", "a@b", "release-1.0", "x.locked", "@x", "@", "a./b", "a\u0085b"]) expect([name, gitBranchName(name)]).toEqual([name, true]);
  for (const name of ["bad name", "a..b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{b", "a//b", "/a", "a/", "a.", "-a", "HEAD", ".a", "a/.b", "a.lock", "a.lock/b", "a\tb", "a\u007fb"]) expect([name, gitBranchName(name)]).toEqual([name, false]);
});
