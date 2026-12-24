import { afterEach, expect, it, spyOn } from "bun:test";
import type { Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { addressOf, fixed, folderOf, linkToFile, nameOf, placed, read, wholePath, withoutPart } = await import("./files.ts");

const asked = spyOn(globalThis, "fetch");
afterEach(() => { asked.mockReset(); });

it("tells a file from the line in it", () => {
  expect(["a/b.ts:12", "a/b.ts:12:5", "a/b.ts#L12-L20", "C:\\a\\b.ts", "a/12"].map(placed)).toEqual([
    { path: "a/b.ts", line: 12 }, { path: "a/b.ts", line: 12 }, { path: "a/b.ts", line: 12 }, { path: "C:\\a\\b.ts", line: null }, { path: "a/12", line: null },
  ]);
});

it("takes the heading a link names off its file, and leaves a line of it", () => {
  expect(["docs/guide.md#a-heading", "a.ts#L12", "a.ts#L12-L20", "C#/a.md", "notes#1.md"].map(withoutPart)).toEqual(["docs/guide.md", "a.ts#L12", "a.ts#L12-L20", "C#/a.md", "notes#1.md"]);
  expect(["~/a", "~", "~a.md", "C:\\a", "C:a"].map((path) => wholePath({ folder: "/x" } as Pane, path))).toEqual(["~/a", "~", "/x/~a.md", "C:\\a", "/x/C:a"]);
});

it("tells the folder of a file, also of one that stands at the root", () => {
  expect(["/README.md", "/a/b.ts", "a.ts", "C:\\a.ts", "C:\\x\\a.ts"].map(folderOf)).toEqual(["/", "/a", "", "C:", "C:\\x"]);
});

it("shows the chat whatever a file in it is called", () => {
  const pc = { address: "" } as PcView;
  expect(addressOf(pc, "p", "a/bad\uD800.ts")).toBe(`/next/pane/p/file/${encodeURIComponent("a/bad\uFFFD.ts")};${encodeURIComponent("a/bad\uFFFD.ts")}`);
  // how it wrote a name goes along, where it may have left out folders, and stays there once the pane's own is known
  expect([addressOf(pc, "p", "b.ts:3", "/x/docs"), addressOf(pc, "p", "/x/b.ts:3", "/x/docs")]).toEqual(["/next/pane/p/file/%2Fx%2Fdocs%2Fb.ts%3A3;b.ts", "/next/pane/p/file/%2Fx%2Fb.ts%3A3"]);
  expect([fixed({ folder: "/x" } as Pane, "file/b.ts%3A3;b.ts"), fixed({ folder: "/x" } as Pane, "file/b.ts"), fixed({ folder: "/x" } as Pane, "web/a%3Bb")]).toEqual(["file/%2Fx%2Fb.ts%3A3;b.ts", "file/%2Fx%2Fb.ts", "web/a%3Bb"]);
  // up from the folder of the text, not from the pane's
  expect(addressOf(pc, "p", "..", "/x/docs")).toBe("/next/pane/p/file/%2Fx%2Fdocs%2F..;..");
  expect(placed(decodeURIComponent(linkToFile(pc, "p", "report:12").split("/").at(-1)!)).path).toBe("report:12");
  expect(nameOf(`${"/".repeat(100_000)}a.ts`)).toBe("a.ts");
});

it("lets nobody edit a text whose lines end in more than one way, as saving it would change them all, and keeps the mark at its start", async () => {
  const opened = async (text: string) => {
    asked.mockResolvedValueOnce(new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", etag: '"1"', allow: "GET, PUT" } }));
    return read("", "p", "a.txt");
  };
  expect(await opened("\ufeffone\r\ntwo\r\n")).toEqual({ kind: "text", text: "\ufeffone\ntwo\n", tag: '"1"', ends: "\r\n", editable: true });
  expect(await opened("one\r\ntwo\n")).toMatchObject({ editable: false });
  expect(await opened("one\rtwo")).toMatchObject({ editable: false });
});
