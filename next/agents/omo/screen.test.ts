import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { queued } from "../pi/screen.ts";
import { input, press } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/5.1.188-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("answers a question with its number, and hands several in together", () => {
  expect(press(recorded("one-56"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("several"), option("1", "3"))).toMatchObject({ key: "1" });
  expect(press(recorded("several-ticked"), option("1", "3"))).toMatchObject({ key: "tab", last: true });
  expect(press(recorded("several-ticked"), option("1"))).toMatchObject({ key: "3" });
  expect(press(recorded("review-56"), option("1"))).toMatchObject({ key: "enter", last: true });
});

it("writes own words in their line only, and hands in what stands there", () => {
  expect(press(recorded("one-56"), own("by sea"))).toMatchObject({ key: "down" });
  expect(press(recorded("own-56"), own("by sea"))).toMatchObject({ text: "by sea" });
  // a number would be one of the words
  expect(press(recorded("own-56"), option("1"))).toBeNull();
  const long = recorded("own-long-56");
  expect(press(long, own("by sea, then on foot over the hill and through the long tunnel"))).toMatchObject({ key: "enter", last: true });
  expect(press(long, own("by sea"))).toBeNull();
});

it("finds its input line while it works", () => {
  expect(["working-56", "queued", "pending-56", "draft-56", "one-56"].map((name) => input(recorded(name)))).toEqual(["empty", "empty", "empty", "draft", null]);
  expect(["queued", "working-56"].map((name) => queued(recorded(name)))).toEqual([1, 0]);
});
