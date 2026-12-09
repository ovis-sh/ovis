import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `bun test` takes its arguments as filters: a path among others that matches no file is passed over without a word,
 * and the job stays green (only a run whose every filter matches nothing fails). A test file a workflow names must exist,
 * or the job no longer runs what it says it runs.
 */
const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const TEST_PATH = /(?<![\w./-])(?:\.\/)?((?:[\w-]+\/)+[\w.-]+\.test\.tsx?)(?![\w.-])/g;

/** Each test file path a workflow's text names that `exists` does not find, as `file:line path`. */
function missingTestPaths(workflows: ReadonlyMap<string, string>, exists: (path: string) => boolean): string[] {
  const missing: string[] = [];
  for (const [file, text] of workflows) {
    for (const [index, line] of text.split("\n").entries()) {
      for (const match of line.matchAll(TEST_PATH)) if (!exists(match[1]!)) missing.push(`${file}:${index + 1} ${match[1]}`);
    }
  }
  return missing;
}

describe("the test files the workflows run", () => {
  it("all exist", () => {
    const workflows = new Map(readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name)).map((name) => [name, readFileSync(join(WORKFLOWS, name), "utf8")] as const));
    expect(workflows.size).toBeGreaterThan(0);
    expect(missingTestPaths(workflows, (path) => existsSync(join(ROOT, path)))).toEqual([]);
  });

  it("names a path that is gone, with or without ./, and leaves other words alone", () => {
    const planted = new Map([["ci.yml", [
      "      - run: bun test ./scripts/here.test.ts ./server/gone.test.ts",
      "      # run scripts/also-gone.test.tsx again; see notes.test.ts.md and https://x.test.ts/y",
    ].join("\n")]]);
    expect(missingTestPaths(planted, (path) => path === "scripts/here.test.ts")).toEqual(["ci.yml:1 server/gone.test.ts", "ci.yml:2 scripts/also-gone.test.tsx"]);
  });
});
