import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Each workspace says in one line why it is a package of its own (`purpose` in its package.json). A shared package
 * under packages/ earns that by having at least two workspaces depend on it: one with a single user belongs inside it.
 */
const repo = join(import.meta.dir, "../..");
type Manifest = { name: string; purpose?: unknown; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

function purposeProblems(workspaces: ReadonlyMap<string, Manifest>): string[] {
  const problems: string[] = [];
  for (const [dir, manifest] of workspaces) {
    const purpose = manifest.purpose;
    if (typeof purpose !== "string" || purpose.trim() === "" || purpose.includes("\n") || purpose.length > 160) {
      problems.push(`${dir}/package.json has no one-line purpose (at most 160 characters). Fix: add "purpose": why this is a package of its own`);
    }
    if (!dir.startsWith("packages/")) continue;
    const users = [...workspaces].filter(([, other]) => Object.hasOwn({ ...other.dependencies, ...other.devDependencies }, manifest.name)).map(([other]) => other);
    if (users.length < 2) {
      problems.push(`${dir} is a shared package that ${users.length ? `only ${users[0]}` : "no workspace"} depends on. Fix: move it into the workspace that uses it, or list it where a second one imports it`);
    }
  }
  return problems;
}

const workspaces = new Map((JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { workspaces: string[] }).workspaces
  .map((dir) => [dir, JSON.parse(readFileSync(join(repo, dir, "package.json"), "utf8")) as Manifest]));

describe("workspace purposes", () => {
  it("give every workspace one line on why it is its own package, and every shared package two users", () => {
    expect(workspaces.size).toBeGreaterThan(0);
    expect(purposeProblems(workspaces)).toEqual([]);
  });

  it("fail a missing or multi-line purpose and a shared package with one user", () => {
    const app = (deps: string[], purpose: unknown = "an app") => ({ name: "@x/app", purpose, dependencies: Object.fromEntries(deps.map((dep) => [dep, "workspace:*"])) });
    const fixture = new Map<string, Manifest>([
      ["apps/a", { ...app(["@x/shared", "@x/single"]), name: "@x/a" }],
      ["apps/b", { ...app(["@x/shared"], "two\nlines"), name: "@x/b" }],
      ["apps/c", { name: "@x/c" }],
      ["packages/shared", { name: "@x/shared", purpose: "shared by a and b" }],
      ["packages/single", { name: "@x/single", purpose: "used by a only" }],
    ]);
    expect(purposeProblems(fixture).map((problem) => problem.split(" ")[0])).toEqual(["apps/b/package.json", "apps/c/package.json", "packages/single"]);
    expect(purposeProblems(fixture).every((problem) => problem.includes("Fix: "))).toBe(true);
  });
});
