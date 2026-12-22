import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, createElement } from "react";
import type { Colours } from "../lib/editorColours.ts";
import { SYNC_HIGHLIGHT_LIMIT } from "../lib/highlight.ts";
import { openPage } from "../lib/page.fixture.ts";
import { VIRTUAL_HIGHLIGHT_CHARS } from "../lib/sourcePreview.ts";
import { useEditorColours } from "./EditorColours.tsx";

/** The highlighter's worker, which answers when the test says so. */
class HeldWorker {
  static asked: { id: number; source: string; worker: HeldWorker }[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  postMessage({ id, request }: { id: number; request: { source: string } }): void { HeldWorker.asked.push({ id, source: request.source, worker: this }); }
  terminate(): void {}
}
const answer = (given: "colours" | "nothing" = "colours") => act(async () => {
  const { id, source, worker } = HeldWorker.asked.at(-1)!;
  worker.onmessage!({ data: { id, result: given === "nothing" ? null : { lengths: Uint32Array.of(source.length), roles: Uint8Array.of(1) } } } as MessageEvent);
  await Promise.resolve();
});
const asked = () => HeldWorker.asked.map(({ source }) => source.at(-1));

const realWorker = globalThis.Worker;
let page: ReturnType<typeof openPage>;
let seen: Colours | null = null;
function Probe({ source, language }: { source: string; language: string | null }) {
  seen = useEditorColours(source, language);
  return null;
}
const draw = (source: string, language: string | null = "ts") => page.render(createElement(Probe, { source, language }));
const long = (end: string) => "x".repeat(SYNC_HIGHLIGHT_LIMIT) + end;

beforeEach(() => {
  HeldWorker.asked = [];
  globalThis.Worker = HeldWorker as unknown as typeof Worker;
  page = openPage();
});
afterEach(async () => {
  await page.close();
  globalThis.Worker = realWorker;
});

test("asks for one text at a time, then for the newest, and keeps the last colours until then", async () => {
  await draw(long("a"));
  expect(seen).toBeNull();
  for (const end of ["b", "c", "d"]) await draw(long(end));
  expect(asked()).toEqual(["a"]);
  await answer();
  expect(seen!.source).toBe(long("a"));
  expect(asked()).toEqual(["a", "d"]);
  await draw(long("e"));
  expect(seen!.source).toBe(long("a"));
  await answer();
  expect(seen!.source).toBe(long("d"));
  await answer();
  expect(seen!.source).toBe(long("e"));
  expect(asked()).toEqual(["a", "d", "e"]);
});

test("asks no more for a text the highlighter gave up on", async () => {
  await draw(long("a"));
  await answer("nothing");
  expect(seen).toBeNull();
  await draw(long("b"));
  expect(seen).toBeNull();
  expect(asked()).toEqual(["a"]);
});

test("colours a short text at once, and one with no language or past the limit never", async () => {
  await draw("const a = 1;");
  expect(seen!.source).toBe("const a = 1;");
  await draw("const a = 1;", null);
  expect(seen).toBeNull();
  await draw("x".repeat(VIRTUAL_HIGHLIGHT_CHARS + 1));
  expect(seen).toBeNull();
  expect(asked()).toEqual([]);
});

test("asks the worker for a short text too, where only the worker knows its language", async () => {
  await draw("fn a() {}", "rust");
  expect(asked()).toEqual(["}"]);
  await answer();
  expect(seen!.source).toBe("fn a() {}");
});
