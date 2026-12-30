import { expect, test } from "bun:test";
import type { Open } from "./open.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { meet, metOf } = await import("./arrives.ts"), { withPage } = await import("./with-open.ts");

const url = "https://example.com/", uses = (at: number) => ({ page: { url, at, driven: "p" } }), hands = (at: number) => ({ handed: { at, reason: "Sign in" } });

test("a page is news once as its agent begins to use it or hands it over, and not where it was there before", () => {
  let met: ReturnType<typeof metOf> | undefined;
  const isNews = (pane: Parameters<typeof metOf>[1], place = "|p"): boolean => { const next = meet(met, metOf(place, pane)); met = next.met; return next.isNews; };
  expect([isNews(uses(5)), isNews(uses(5))]).toEqual([false, false]);
  // one that it only opened is told in the chat
  expect([isNews({}), isNews({ page: { url, at: 6 } })]).toEqual([false, false]);
  expect([isNews(uses(7)), isNews(uses(7))]).toEqual([true, false]);
  expect([isNews({ ...uses(7), ...hands(9) }), isNews({ ...uses(7), ...hands(9) }), isNews(uses(7))]).toEqual([true, false, false]);
  // one from before the last that is known comes to light as that one ends
  expect([isNews(uses(6)), isNews(hands(8)), isNews(hands(10))]).toEqual([false, false, true]);
  expect([isNews(uses(20), "|q"), isNews(uses(21)), isNews(uses(21))]).toEqual([false, false, false]);
});

test("a page that comes by itself takes the place of another agent's, and of nothing that a person has", () => {
  const box = (id: number, at: string, pane = "p"): Open => ({ id, at, pane, was: [] }), ids = (all: readonly Open[]) => all.map(({ id, at, pane }) => `${id} ${pane} ${at}`);
  expect(ids(withPage([box(1, "file/a"), box(2, "web/x")], "p", () => true))).toEqual(["1 p file/a", "2 p web/x", "3 p web/-"]);
  const other = [box(1, "web/-", "q")], came = withPage(other, "p", () => true);
  expect([ids(came), came[0]!.was]).toEqual([["1 p web/-"], [{ pane: "q", at: "web/-" }]]);
  expect(ids(withPage(other, "p", () => false))).toEqual(["1 q web/-", "2 p web/-"]);
  expect(withPage(came, "p", () => true)).toBe(came);
});
