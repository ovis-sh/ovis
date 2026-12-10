import { describe, expect, it } from "bun:test";
import { withHistoryMb } from "./hc-config.ts";

describe("withHistoryMb", () => {
  it("writes history_mb = 10 first where the file sets none, and leaves every other line as it was", () => {
    expect(withHistoryMb("")).toBe("history_mb = 10\n");
    const theirs = "# my hc\nshell = [\"fish\"]\n\n[machines.box]\nhistory_mb = 3\n";
    expect(withHistoryMb(theirs)).toBe(`history_mb = 10\n${theirs}`);
  });

  it("leaves a history_mb the person set, bare or quoted, at any value", () => {
    for (const theirs of ["history_mb = 3\n", "  \"history_mb\" = 50\nshell = [\"zsh\"]", "notes = false\n'history_mb'=0.5\n[x]\ny = 1\n"]) {
      expect(withHistoryMb(theirs)).toBe(theirs);
    }
  });
});
