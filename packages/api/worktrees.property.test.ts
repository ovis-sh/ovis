import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { testGitEnv } from "../../scripts/test-git.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Workspace } from "../wire/v1.ts";
import { add, worktreesOf } from "./worktrees.ts";

/** Two repositories of this PC: one with its Git directory in its checkout, one keeping it apart (`git init --separate-git-dir`), each with a linked checkout. */
let base: string, main: { plain: string; apart: string }, tree: { plain: string; apart: string };

const git = (cwd: string, ...args: string[]): void => {
  const { exitCode, stderr } = Bun.spawnSync(["git", "-C", cwd, ...args], { env: testGitEnv(), stdout: "pipe", stderr: "pipe" });
  if (exitCode !== 0) throw new Error(`${args.join(" ")}: ${stderr.toString()}`);
};

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "worktrees-main-")));
  const at = (name: string): string => join(base, name);
  // a repository as every repository is, with a linked checkout
  git(base, "init", "-q", "-b", "main", at("plain-app"));
  git(at("plain-app"), "commit", "-q", "--allow-empty", "-m", "one");
  git(at("plain-app"), "worktree", "add", "-q", "-b", "side", at("plain-side"));
  // the same with its Git directory in a folder of its own, which git then names as the main checkout
  git(base, "init", "-q", "-b", "main", `--separate-git-dir=${at("apart-meta")}`, at("apart-app"));
  git(at("apart-app"), "commit", "-q", "--allow-empty", "-m", "one");
  git(at("apart-app"), "worktree", "add", "-q", "-b", "side", at("apart-side"));
  main = { plain: at("plain-app"), apart: at("apart-app") };
  tree = { plain: at("plain-side"), apart: at("apart-side") };
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** A workspace in a generated folder below a main checkout, in either repository. */
const folder = fc.record({
  kind: fc.constantFrom<"plain" | "apart">("plain", "apart"),
  below: fc.array(fc.stringMatching(/^[a-z][a-z0-9._-]{0,9}$/), { maxLength: 3 }),
});

it("names the folder with the files as the main checkout of a separate Git directory, from any folder in it (#9004)", async () => {
  await fc.assert(fc.asyncProperty(folder, async ({ kind, below }) => {
    const folder = join(main[kind], ...below);
    mkdirSync(folder, { recursive: true });
    const workspace = { id: "w", name: "w", panes: [], folder } as unknown as Workspace;
    const listed = await worktreesOf(workspace, []);
    expect(listed.map((one) => one.path)).toEqual([main[kind], tree[kind]]);
    expect(listed.map((one) => one.branch)).toEqual(["main", "side"]);
  }), {
    numRuns: 40,
    examples: [
      // the bug itself: the list named the separate Git directory instead of the folder with the files
      [{ kind: "apart", below: [] }],
      [{ kind: "apart", below: ["src", "deep"] }],
      [{ kind: "plain", below: [] }],
    ],
  });
});

it("creates a new worktree under the folder with the files, not the Git directory, where the Git directory is kept apart (#9004)", async () => {
  const home = join(base, "home"), before = process.env["HOME"];
  let n = 0;
  process.env["HOME"] = home;
  try {
    await fc.assert(fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9-]{0,9}$/), async (name) => {
      const branch = `probe-${name}-${n++}`;
      const workspace = { id: "w", name: "w", panes: [], folder: main.apart } as unknown as Workspace;
      const made = await add(workspace, { do: "new_worktree", workspace: "w", branch, base: "main" });
      expect(made.folder).toBe(join(home, ".herdr", "worktrees", basename(main.apart), branch.replaceAll("/", "-")));
      expect(JSON.parse(made.label)).toMatchObject({ repo_root: main.apart, repo_name: basename(main.apart) });
    }), {
      numRuns: 4,
      examples: [["fix-probe"]],
    });
  } finally {
    if (before === undefined) delete process.env["HOME"]; else process.env["HOME"] = before;
  }
});
