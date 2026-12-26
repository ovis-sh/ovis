import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { PageFiles } from "./page-files.ts";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** The fields of a page whose Chrome answers at once, but for what `takes` does with files that a field is given. */
function fields(takes: () => Promise<void> = async () => undefined) {
  const hears = new Map<string, (params: Record<string, unknown>) => void>(), wants = { from: "jobs.example", takes: "", many: true, folder: false };
  const chrome = {
    call: async (method: string) => method === "DOM.resolveNode" ? { object: { objectId: "node" } } : method === "Runtime.callFunctionOn" ? { result: { value: wants } } : { executionContextId: 1 },
    on: (method: string, listener: (params: Record<string, unknown>) => void) => { hears.set(method, listener); return () => hears.delete(method); },
  };
  const files = new PageFiles(chrome, "page", takes, () => undefined);
  files.hears("session");
  return {
    files,
    ask: async (backendNodeId: number): Promise<string> => { hears.get("Page.fileChooserOpened")!({ frameId: "page", backendNodeId }); await files.known(); return files.asked()!.id; },
  };
}
const MINUTE = 60_000;

it("says that a page has no more use for a file only some time after that went, and not while somebody is back there", async () => {
  const { files, ask } = fields(), gone: string[] = [];
  await files.gives(await ask(1), ["/a"], "one", () => gone.push("a"));
  jest.advanceTimersByTime(60 * MINUTE);
  files.comes("two");
  await files.gives(await ask(2), ["/b"], "two", () => gone.push("b"));
  jest.advanceTimersByTime(9 * MINUTE);
  // back, and on again later: it is kept for as long once more
  files.comes("one");
  jest.advanceTimersByTime(9 * MINUTE);
  files.comes("three");
  expect(gone).toEqual([]);
  jest.advanceTimersByTime(MINUTE);
  expect(gone).toEqual(["b"]);
  files.comes("four");
  jest.advanceTimersByTime(9 * MINUTE);
  expect(gone).toEqual(["b", "a"]);
  jest.advanceTimersByTime(60 * MINUTE);
  expect(gone).toEqual(["b", "a"]);
});

it("has no more use for any file once it is closed, and no timer left", async () => {
  const { files, ask } = fields(), gone: string[] = [];
  for (const name of ["a", "b"]) await files.gives(await ask(1), [name], "one", () => gone.push(name));
  files.comes("two");
  expect(jest.getTimerCount()).toBe(2);
  files.ends();
  expect([gone, jest.getTimerCount()]).toEqual([["a", "b"], 0]);
});

it("keeps asking for a file that the field did not take, and nobody is told then that it is not needed", async () => {
  let takes = false;
  const { files, ask } = fields(async () => { if (!takes) throw new Error("Could not find node with given id"); }), gone: string[] = [], id = await ask(1);
  expect(await files.gives(id, ["/a"], "one", () => gone.push("a"))).toBe(false);
  expect(files.asked()?.id).toBe(id);
  files.ends();
  expect(gone).toEqual([]);
  takes = true;
  expect(await files.gives(id, ["/a"], "one", () => gone.push("a"))).toBe(true);
});

it("asks for the newest one only, and for none that was given up before it was known", async () => {
  const { files, ask } = fields(), first = await ask(1), second = await ask(2);
  expect(second).not.toBe(first);
  expect(await files.gives(first, ["/a"], "one", () => undefined)).toBe(false);
  const third = ask(3).catch(() => "none");
  files.passes("Input.dispatchMouseEvent", { type: "mousePressed" });
  expect([await third, files.asked()]).toEqual(["none", undefined]);
});
