import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { collieFiles } from "./collie.ts";

it("keeps a Collie's folder and memory without replacing a person's edits", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-collie-home-"));
  try {
    const first = collieFiles(root), memory = "# Memory\n\nRemember this.\n";
    Bun.write(first.memory, memory);
    const again = collieFiles(root);
    expect(again).toEqual(first);
    expect(readFileSync(again.memory, "utf8")).toBe(memory);
    expect(existsSync(join(first.dot, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(first.dot, "CLAUDE.md"))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

