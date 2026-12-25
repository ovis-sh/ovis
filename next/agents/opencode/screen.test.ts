import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { input, press, question } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("goes to a button only where the colours tell which one the keys are on", () => {
  const screen = recorded("2.2.2-permission.ansi"), plain = Bun.stripANSI(screen);
  expect(press(screen, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(screen, option("2"))).toMatchObject({ key: "right" });
  expect(press(screen, option("3"))).toMatchObject({ key: "left" });
  expect(press(plain, option("1"))).toBeNull();
  // Escape is always the last one
  expect(press(plain, option("3"))).toMatchObject({ key: "escape", last: true });
});

it("answers a question by number, ticks before it goes on, and writes own words behind the last one", () => {
  const one = recorded("1.2.27-question-narrow.txt"), ticked = recorded("2.2.2-question-ticked.ansi"), writing = recorded("2.2.2-question-writing.ansi");
  expect(press(one, option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(one, own("green"))).toMatchObject({ key: "3" });
  expect(press(ticked, option("1"))).toMatchObject({ key: "tab", last: true });
  expect(press(ticked, option("1", "3"))).toMatchObject({ key: "3" });
  expect(press(ticked, option("2"))).toMatchObject({ key: "1" });
  expect(press(writing, own("by hand"))).toMatchObject({ text: "by hand" });
  // a number would be one more word there
  expect(press(writing, option("1"))).toBeNull();
});

it("goes back, says what a question was answered with, and takes another answer in its place", () => {
  const words = "mongo, on the machine of the team that has it already, as nobody wants to look after another one of those";
  const first = recorded("2.2.2-question-back-option.ansi"), typed = recorded("2.2.2-question-back-own.ansi"), many = recorded("2.2.2-question-back-many.ansi");
  expect(question(first)).toMatchObject({ write: true, options: [{ label: "Postgres (Recommended)" }, { label: "SQLite" }], given: { options: ["2"], text: words } });
  expect(question(typed)).toMatchObject({ write: true, given: { options: [], text: words } });
  expect(question(many)).toMatchObject({ back: "left", many: true, write: true, given: { options: ["1"], text: "the invoices" } });
  for (const screen of [first, typed]) expect(question(screen)!.back).toBeUndefined();
  expect(press(first, option("1"))).toMatchObject({ key: "1", last: true });
  expect(press(first, own("redis"))).toMatchObject({ key: "3" });
  // where the pointer is on own words, a number would be one more of them
  for (const answer of [option("1"), own("redis")]) expect(press(typed, answer)).toMatchObject({ key: "up" });
  expect(press(many, { options: ["1"], text: "the invoices" })).toMatchObject({ key: "tab", last: true });
  // own words go only as what they were said to be
  expect(press(many, { ...option("1"), over: "the invoices" })).toMatchObject({ key: "up" });
  expect(press(many, option("1"))).toBeNull();
  // the same question while they are open to be written, or its id would be another one
  const writing = recorded("2.2.2-question-back-writing.ansi");
  expect(question(writing)!.options).toEqual(question(first)!.options);
  expect(press(writing, { ...own("by hand"), over: words })).toMatchObject({ key: "ctrl+u" });
  expect(press(writing, own("by hand"))).toBeNull();
});

it("takes no message where the shell would get it, or a list lies over the line", () => {
  expect(input(recorded("2.2.2-draft.ansi"))).toBe("draft");
  for (const name of ["2.2.2-shell.ansi", "2.2.2-sessions.ansi"]) expect(input(recorded(name))).toBeNull();
});
