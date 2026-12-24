import { expect, it } from "bun:test";
import { join } from "node:path";
import { korean } from "./reasons.ts";

/** Where what a change of the workspaces is refused with comes from. */
const FILES = ["work", "worktrees", "core-change", "core-line", "herdr", "herdr-ids"];
/** These have words of their own, by their code (worktree.tsx, screens/delete-worktree.tsx). */
const CODED = /^fatal: invalid reference|contains modified or untracked files$/;

it("has every sentence with which this PC refuses a change of its workspaces", async () => {
  const said = (await Promise.all(FILES.map((name) => Bun.file(join(import.meta.dirname, `../server/${name}.ts`)).text()))).flatMap((text) =>
    // one that nobody knows the end of is not shown
    [...text.matchAll(/new (?:Error|Refusal)\((?:"([^"]+)"|`([^`]+)`)(?!, "unsure")/g)].map(([, plain, made]) => plain ?? made!.replace(/\$\{[^}]*\}/g, "x"))).filter((one) => !one.includes("${") && !CODED.test(one));
  expect(said.length).toBeGreaterThan(30);
  expect(said.filter((one) => !/[가-힣]/.test(korean(one)))).toEqual([]);
});

it("names what the sentence names, and gives the reason behind it in Korean too", () => {
  expect(["There is no folder /home/me/$1 shop", "There is no pane w1:p2", "There is no tab t1", "There is no gemini on this PC",
    "The new terminal is open, but nothing was started in it: its shell went to /srv", "The new terminal is open, but nothing was started in it: pane.read: no such pane",
    "shop is also open in one, two. Close that first", "fatal: a branch named 'x' already exists"].map(korean)).toEqual([
    "폴더가 없어요: /home/me/$1 shop", "이제 없는 패널이에요.", "이제 없는 탭이에요.", "이 PC에 없는 프로그램이에요: gemini",
    "새 터미널은 열었지만 안에서 아무것도 시작하지 못했어요. 셸이 다른 폴더로 갔어요: /srv", "새 터미널은 열었지만 안에서 아무것도 시작하지 못했어요. pane.read: no such pane",
    "다른 곳에서도 열려 있어요. 먼저 닫으세요: one, two", "fatal: a branch named 'x' already exists",
  ]);
});
