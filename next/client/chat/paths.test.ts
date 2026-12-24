import { expect, it } from "bun:test";
import { isPath, pathsIn } from "./paths.ts";

const paths = (text: string): string[] => pathsIn(text).flatMap((part) => typeof part === "string" ? [] : [part.path]);

it("finds the files a text names, up to the word that is written onto them, and nothing else", () => {
  expect(pathsIn("see apps/web/src/app.ts:12:8.")).toEqual(["see ", { path: "apps/web/src/app.ts:12:8" }, "."]);
  expect(paths("Saved to docs/shots/demo-mobile.mp4 and ~/out/shot.png, see /tmp/run.log and a/b.ts#L12-L18.")).toEqual(["docs/shots/demo-mobile.mp4", "~/out/shot.png", "/tmp/run.log", "a/b.ts#L12-L18"]);
  expect(paths("docs/a.md를 열고 파일apps/web/src/앱.ts에서 확인, ~/사진/화면.png")).toEqual(["docs/a.md", "~/사진/화면.png"].toSpliced(1, 0, "apps/web/src/앱.ts"));
  expect(paths("修改了apps/web/src/a.ts和docs/b.md")).toEqual(["apps/web/src/a.ts", "docs/b.md"]);
  expect(paths("and/or, e.g. v1.2.3, 1.0/2.5, README.md, TCP/IP")).toEqual([]);
});

it("knows a file in code by its look", () => {
  for (const code of ["README.md", "a/b.ts#L3", "/tmp/a.log", "main.c", "tool.ts", "~/My Docs/notes v2.md:3", "docs/화면 캡처.png", "C:\\repo\\a.ts", "C:/repo/a.ts", "C:\\repo/src/a.ts", "..\\a\\b.ts"]) expect([code, isPath(code)]).toEqual([code, true]);
  for (const code of ["bun test", "1.2.3", "a/b", "foo()", "process.env", "Math.random", "bun scripts/check.ts", "a.ts b.ts", "my notes.md"]) expect([code, isPath(code)]).toEqual([code, false]);
});

it("takes no time over what is none", () => {
  const start = performance.now();
  for (const line of ["+".repeat(48_000), "+/".repeat(24_000), "a/".repeat(24_000), "a.".repeat(24_000), "a b ".repeat(12_000), "/a ".repeat(16_000)]) { pathsIn(`${line}/.`); isPath(line); isPath(`/${line}`); }
  expect(performance.now() - start).toBeLessThan(500);
});

it("begins a path of Windows at its drive", () => {
  expect(pathsIn("See C:/repo/a.ts and https://a.example/b.ts")).toEqual(["See ", { path: "C:/repo/a.ts" }, " and https://a.example/b.ts"]);
});
