import { expect, it } from "bun:test";
import { isFolder, isPath, nameFrom, pathsIn, sharedEnds } from "./paths.ts";

const paths = (text: string): string[] => pathsIn(text).flatMap((part) => typeof part === "string" ? [] : [part.path]);

it("finds the files a text names, up to the word that is written onto them, and nothing else", () => {
  expect(pathsIn("see apps/web/src/app.ts:12:8.")).toEqual(["see ", { path: "apps/web/src/app.ts:12:8" }, "."]);
  expect(paths("Saved to docs/shots/demo-mobile.mp4 and ~/out/shot.png, see /tmp/run.log and a/b.ts#L12-L18.")).toEqual(["docs/shots/demo-mobile.mp4", "~/out/shot.png", "/tmp/run.log", "a/b.ts#L12-L18"]);
  expect(paths("docs/a.md를 열고 파일apps/web/src/앱.ts에서 확인, ~/사진/화면.png")).toEqual(["docs/a.md", "~/사진/화면.png"].toSpliced(1, 0, "apps/web/src/앱.ts"));
  expect(paths("修改了apps/web/src/a.ts和docs/b.md")).toEqual(["apps/web/src/a.ts", "docs/b.md"]);
  expect(paths("and/or, e.g. v1.2.3, 1.0/2.5, README.md, TCP/IP")).toEqual([]);
  // what looks like one loses its beginning, so it has to be one
  expect(paths("Ask him/her.Then go on. Vue.js/React.js, example.com/a.html, a/b.length")).toEqual([]);
  expect(paths("/tmp/a.length, a/b.length:3, conf.d/a.conf, socket.x/index.js, .github/a.yml")).toEqual(["/tmp/a.length", "a/b.length:3", "conf.d/a.conf", "socket.x/index.js", ".github/a.yml"]);
});

it("knows a file in code by its look", () => {
  for (const code of ["README.md", "a/b.ts#L3", "/tmp/a.log", "main.c", "tool.ts", "~/My Docs/notes v2.md:3", "docs/화면 캡처.png", "C:\\repo\\a.ts", "C:/repo/a.ts", "C:\\repo/src/a.ts", "..\\a\\b.ts", "Main.java", "a/b.length", "user.name:3"]) expect([code, isPath(code)]).toEqual([code, true]);
  for (const code of ["bun test", "1.2.3", "a/b", "foo()", "process.env", "Math.random", "bun scripts/check.ts", "a.ts b.ts", "my notes.md", "user.name", "items.map", "Math.log", "Node.js", "example.com/a.html"]) expect([code, isPath(code)]).toEqual([code, false]);
});

it("takes no time over what is none", () => {
  const start = performance.now();
  for (const line of ["+".repeat(48_000), "+/".repeat(24_000), "a/".repeat(24_000), "a.".repeat(24_000), "a b ".repeat(12_000), "/a ".repeat(16_000)]) { pathsIn(`${line}/.`); isPath(line); isPath(`/${line}`); isFolder(line); isFolder(`${line}/`); nameFrom(line, sharedEnds([line])); }
  expect(performance.now() - start).toBeLessThan(500);
});

it("begins a path of Windows at its drive", () => {
  expect(pathsIn("See C:/repo/a.ts and https://a.example/b.ts")).toEqual(["See ", { path: "C:/repo/a.ts" }, " and https://a.example/b.ts"]);
});

it("knows a folder in code by the slash at its end, and not the address of a page", () => {
  for (const code of ["next/client/", "src/", "~/shots/", "../docs/"]) expect([code, isFolder(code)]).toEqual([code, true]);
  for (const code of ["/api/v1/", "src", "a b/", "1/2/", "https://a.example/", "//"]) expect([code, isFolder(code)]).toEqual([code, false]);
});

it("shows a file by its name, with as much of the folder as tells it from another of that name", () => {
  const names = (...paths: string[]): string[] => { const shared = sharedEnds(paths); return paths.map((path) => path.slice(nameFrom(path, shared))); };
  expect(names("docs/plan.md", "/home/me/a.ts:12", "./b.ts#L3", "/c.ts", "d.ts", "next/client/", "C:\\repo\\e.ts")).toEqual(["plan.md", "a.ts:12", "b.ts#L3", "c.ts", "d.ts", "client/", "e.ts"]);
  expect(names("src/api/index.ts:3", "src/web/index.ts", "index.ts", "plan.md")).toEqual(["api/index.ts:3", "web/index.ts", "index.ts", "plan.md"]);
  // only a folder further up is another
  expect(names("one/src/a.ts", "two/src/a.ts")).toEqual(["one/src/a.ts", "two/src/a.ts"]);
  // the same file, once written short
  expect(names("/home/me/shop/src/a.ts", "src/a.ts", "a.ts")).toEqual(["a.ts", "a.ts", "a.ts"]);
});
