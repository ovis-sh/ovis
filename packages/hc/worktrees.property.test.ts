import { expect, it } from "bun:test";
import { basename } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { repositoryOf } from "./worktrees.ts";

/** A repository on another PC, as git there answers: the folder of its main checkout, where its Git directory is (in the checkout, or kept apart), and its linked checkouts. */
interface Layout {
  main: string;
  meta: string;
  apart: boolean;
  linked: { folder: string; branch: string }[];
  queryLinked: boolean;
  below: string[];
}

const name = fc.stringMatching(/^[a-z][a-z0-9._-]{0,9}$/);
const layout: fc.Arbitrary<Layout> = fc.record({
  main: name,
  meta: name,
  apart: fc.boolean(),
  linked: fc.array(fc.record({ folder: name, branch: name }), { maxLength: 3 }),
  queryLinked: fc.boolean(),
  below: fc.array(name, { maxLength: 3 }),
});

/** Git's answers for this layout, and the folder asked about. */
function answers({ main, meta, apart, linked, queryLinked, below }: Layout) {
  const root = `/srv/${main}`, gitDir = apart ? `/srv-apart/${meta}` : `${root}/.git`;
  const trees = linked.map(({ folder, branch }, n) => ({ folder: `/srv-trees/${n}-${folder}`, branch, own: `${gitDir}/worktrees/${n}-${folder}` }));
  // the first linked checkout is the one asked about, where there is one
  const here = queryLinked && trees.length > 0 ? trees[0]! : null;
  const top = here ? here.folder : root, folder = `${here ? here.folder : root}/${below.join("/")}`, own = here ? here.own : gitDir;
  // `git worktree list` names the Git directory as the repository's own checkout where the two are kept apart
  const block = (path: string, branch: string): string => `worktree ${path}\0HEAD 0123456789abcdef0123456789abcdef01234567\0branch refs/heads/${branch}\0`;
  const listing = [block(apart ? gitDir : root, "main"), ...trees.map((tree) => block(tree.folder, tree.branch))].join("\0");
  const run = async (_cwd: string, args: string[]) => args[0] === "rev-parse"
    ? { ok: true, stdout: `${top}\n${gitDir}\n${own}\n`, stderr: "" }
    : { ok: true, stdout: listing, stderr: "" };
  return { run, folder, root, gitDir, trees, here };
}

it("names the folder with the files as the main checkout of a repository whose Git directory is kept apart (#9004)", async () => {
  await fc.assert(fc.asyncProperty(layout, async (shape) => {
    const { run, folder, root, gitDir, trees, here } = answers(shape);
    const repository = await repositoryOf(folder, { run, real: (path) => path });
    expect(repository.repo_key).toBe(gitDir);
    if (here) {
      // a linked checkout cannot know the main checkout's folder from git: only its own answer is promised
      expect(repository.checkout).toBe(here.folder);
      expect(repository.checkouts.map((one) => one.path)).toContain(here.folder);
    } else {
      expect(repository.repo_root).toBe(root);
      expect(repository.repo_name).toBe(basename(root));
      expect(repository.checkout).toBe(root);
      expect(repository.checkouts.map((one) => one.path)).toEqual([root, ...trees.map((tree) => tree.folder)]);
    }
  }), {
    examples: [
      // the bug itself: git names the separate Git directory as the main checkout
      [{ main: "app", meta: "meta", apart: true, linked: [], queryLinked: false, below: [] }],
      [{ main: "shop", meta: "git-meta", apart: true, linked: [{ folder: "fix", branch: "fix/pay" }], queryLinked: false, below: ["src"] }],
      [{ main: "shop", meta: "shop", apart: false, linked: [], queryLinked: false, below: [] }],
    ],
  });
});
