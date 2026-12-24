import { afterEach, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workspace } from "../protocol/v1.ts";
import { Pulls } from "./pulls.ts";

const root = mkdtempSync(join(tmpdir(), "pulls-")), real = Date.now;
const now = spyOn(Date, "now");
afterEach(() => { now.mockRestore(); rmSync(root, { recursive: true }); });

const workspace = (id: string, repo: string, branch?: string): Workspace => ({ kind: "workspace", id, name: id, panes: [], tabs: [], folder: root, repo: { id: repo, linked: false }, branch });
const pull = (number: number, more: object = {}, checks: string | null = "SUCCESS") =>
  ({ number, url: `https://github.com/a/b/pull/${number}`, state: "OPEN", isDraft: false, isCrossRepository: false, reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: checks && { state: checks } } }] }, ...more });

it.skipIf(process.platform === "win32")("asks once for all branches of a repository, once a minute, and tells how each stands", async () => {
  const gh = join(root, "gh"), log = join(root, "log");
  const answer = { data: { repository: { b0: { nodes: [pull(1, { state: "MERGED" }), pull(2, {}, "FAILURE"), pull(3, { isCrossRepository: true })] }, b1: { nodes: [pull(4, { isDraft: true })] }, b2: { nodes: [] } } } };
  writeFileSync(gh, `#!/bin/sh\necho "$@" >> '${log}'\ncat <<'END'\n${JSON.stringify(answer)}\nEND\n`);
  chmodSync(gh, 0o755);
  const pulls = new Pulls([gh]), all = [workspace("a", "r", "feat/a"), workspace("b", "r", 'od"d'), workspace("c", "r", "main"), workspace("d", "r"), { ...workspace("e", "r"), repo: undefined }];
  const told = async (): Promise<unknown[]> => { pulls.place(all); await Bun.sleep(300); return pulls.place(all).map((one) => one.pull && [one.pull.number, one.pull.state]); };
  expect(await told()).toEqual([[2, "failing"], [4, "draft"], undefined, undefined, undefined]);
  await told();
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  expect(readFileSync(log, "utf8")).toContain('b1:pullRequests(headRefName:"od\\"d",last:5)');
  now.mockImplementation(() => real() + 61_000);
  await told();
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
});
