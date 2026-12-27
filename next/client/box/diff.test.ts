import { expect, it } from "bun:test";
import { hunksOf } from "../../protocol/patch.ts";
import { besides, findsOf, patchOfNew } from "./diff.ts";

it("reads a new file as Git writes one", () => {
  expect(hunksOf(patchOfNew("a.ts", "one\ntwo"))).toMatchObject([{ from: 1, after: 3, lines: [{ n: 1, text: "one", sign: "+" }, { n: 2, text: "two", sign: "+" }] }]);
  expect(patchOfNew("a.ts", "one\n")).toEndWith("@@ -0,0 +1,1 @@\n+one\n");
  expect(hunksOf(patchOfNew("a.ts", ""))).toEqual([]);
});

it("finds words in the lines, and sets what went beside what came", () => {
  const hunks = hunksOf("@@ -1,4 +1,3 @@\n a a\n-b\n-c\n+a\n d\n");
  expect(findsOf(hunks, "a")).toEqual([{ hunk: 0, line: 0, from: 0, to: 1 }, { hunk: 0, line: 0, from: 2, to: 3 }, { hunk: 0, line: 3, from: 0, to: 1 }]);
  expect(findsOf(hunks, "")).toEqual([]);
  expect(besides(hunks[0]!.lines)).toEqual([[0, 0], [1, 3], [2, null], [4, 4]]);
});
