import { afterAll, afterEach, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Records } from "../agents/agent.ts";
import type { Entry, Workspace } from "../protocol/v1.ts";
import { Pulls } from "./pulls.ts";

const root = mkdtempSync(join(tmpdir(), "pulls-")), real = Date.now;
const now = spyOn(Date, "now");
afterEach(() => { now.mockImplementation(real); });
afterAll(() => { now.mockRestore(); rmSync(root, { recursive: true }); });

const workspace = (id: string, repo: string, branch?: string): Workspace => ({ kind: "workspace", id, name: id, panes: [], tabs: [], folder: root, repo: { id: repo, linked: false }, branch });
const pull = (number: number, more: object = {}, checks: string | null = "SUCCESS") =>
  ({ number, title: `T${number}`, url: `https://github.com/a/b/pull/${number}`, state: "OPEN", isDraft: false, isCrossRepository: false, reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: checks && { state: checks } } }] }, ...more });

/** A `gh` that writes down what it was asked, and answers `branches` or `spoken`. */
function scripted(name: string, branches: object, spoken: object): { gh: string; asked: () => string[] } {
  const gh = join(root, name), log = join(root, `${name}.log`);
  writeFileSync(log, "");
  writeFileSync(gh, `#!/bin/sh\necho "$@" >> '${log}'\ncase "$*" in *headRefName*) cat <<'END'\n${JSON.stringify({ data: { repository: branches } })}\nEND\n;; *) cat <<'END'\n${JSON.stringify({ data: spoken })}\nEND\nexit 1;; esac\n`);
  chmodSync(gh, 0o755);
  return { gh, asked: () => readFileSync(log, "utf8").trim().split("\n") };
}
const until = async (is: () => boolean): Promise<void> => { while (!is()) await Bun.sleep(20); };
const told = (pulls: Pulls, all: readonly Workspace[], marks = new Map<string, string>()): unknown[] => pulls.place(all, marks).map((one) => one.pulls?.map(({ number, state }) => `${number} ${state}`).join(", "));

it.skipIf(process.platform === "win32")("asks once for all branches of a repository, once a minute, and tells how each stands", async () => {
  const { gh, asked } = scripted("gh", { b0: { nodes: [pull(1, { state: "MERGED" }), pull(2, {}, "FAILURE"), pull(3, { isCrossRepository: true })] }, b1: { nodes: [pull(4, { isDraft: true })] }, b2: { nodes: [] } }, {});
  const pulls = new Pulls({ find: async () => ({ terminal: "", chat: null }) }, [gh]), all = [workspace("a", "r", "feat/a"), workspace("b", "r", 'od"d'), workspace("c", "r", "main"), workspace("d", "r"), { ...workspace("e", "r"), repo: undefined }];
  // it asks for the list again and again, and `gh` only once
  await until(() => told(pulls, all)[0] !== undefined);
  expect(told(pulls, all)).toEqual(["2 failing, 1 merged", "4 draft", undefined, undefined, undefined]);
  expect(asked()).toHaveLength(1);
  expect(asked()[0]).toContain('b1:pullRequests(headRefName:"od\\"d",last:5)');
  now.mockImplementation(() => real() + 61_000);
  told(pulls, all);
  await until(() => asked().length > 1);
  told(pulls, all);
  expect(asked()).toHaveLength(2);
});

it.skipIf(process.platform === "win32")("tells those that were spoken of in a workspace, and reads a chat again only when its terminal has changed", async () => {
  const { gh, asked } = scripted("spoken", {}, { r0: { p7: pull(7, {}, "PENDING"), p8: null }, r1: null });
  const says = (id: string, text: string): Entry => ({ type: "text", id, at: null, text });
  let reads = 0;
  const records = { read: async (_: string, { before }: { before?: string } = {}) => { reads++; return before === "p1" ? { entries: [says("1", "https://github.com/a/b/pull/7/files, https://github.com/a/b/pull/9x")], before: null } : { entries: [says("2", "https://github.com/no/where/pull/1 (https://github.com/a/b/pull/8)")], before: "p1" }; } } as unknown as Records;
  const pulls = new Pulls({ find: async () => ({ terminal: "", chat: { conversation: "c", records, record: "r", sure: true } }) }, [gh]), all = [{ ...workspace("a", "r"), panes: ["p"] }], marks = new Map([["p", "1"]]);
  await until(() => told(pulls, all, marks)[0] !== undefined);
  expect(told(pulls, all, marks)).toEqual(["7 pending"]);
  expect(asked()[0]).toContain('r0:repository(owner:"a",name:"b"){p8:pullRequest(number:8)');
  now.mockImplementation(() => real() + 122_000);
  told(pulls, all, marks);
  await until(() => asked().length > 1);
  expect(reads).toBe(2);
});
