import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { press, question } from "./screen.ts";

const FOLDER = new URL("recordings/", import.meta.url);
const recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(name, FOLDER), "utf8")).replaceAll("\r", "");
const dialogs = readdirSync(FOLDER).filter((name) => !name.endsWith(".json") && question(recorded(name)));

/** What a key makes of a recorded dialog, as Claude Code 2.1.354 did it when it was tried. */
function after(screen: string, key: string, text = ""): string {
  const lines = screen.split("\n");
  const at = lines.findLastIndex((line) => /^\s*❯ /.test(line)), column = lines[at]!.indexOf("❯");
  const begins = (line: string): number => line.replace("❯", " ").search(/\S/);
  const plain = !/❯ +(?:Submit|Next)\n|\d\. /.test(screen.slice(screen.lastIndexOf("❯")));
  const isRow = (line: string): boolean => /^[ ❯]+(?:\d+\. |(?:Submit|Next)$)/.test(line) || (plain && begins(line) === begins(lines[at]!));
  const put = (row: number, sign: string): void => { lines[row] = lines[row]!.slice(0, column) + sign + lines[row]!.slice(column + 1); };
  if (key === "space") lines[at] = lines[at]!.replace(/\[(.)\]/, (_, tick) => tick === " " ? "[✔]" : "[ ]");
  else if (key === "text") lines[at] = lines[at]!.replace(/(?:Type something else|Tell Claude what to change)$/, text).replace("[ ]", "[✔]");
  else {
    const step = key === "up" ? -1 : 1;
    let next = at + step;
    while (!isRow(lines[next]!)) next += step;
    put(at, " ");
    put(next, "❯");
  }
  return lines.join("\n");
}

/** Answers as the server does, one press and one look, and says what was handed in: the ticks, or the row at `❯`. */
function handedIn(screen: string, choice: Choice): string | null {
  const asked = question(screen);
  for (let presses = 0; presses < 40; presses++) {
    expect(question(screen)).toEqual(asked);
    const next = press(screen, choice);
    if (!next) return null;
    if ("text" in next) screen = after(screen, "text", next.text);
    else if (!next.last) screen = after(screen, next.key);
    else {
      // Enter in /model would change the default
      expect(next.key).toBe(asked!.text.endsWith("for this session") ? "s" : "enter");
      const row = screen.split("\n").findLast((line) => /^\s*❯ /.test(line))!.replace(/^\s*❯ +(?:\d+\. +)?/, "");
      return [...screen.matchAll(/\[✔\] (.*)/g)].map(([, label]) => label).join(", ") || row.split(/ {2,}| ✔$/)[0]!;
    }
  }
  throw new Error("It never handed the answer in");
}

it.each(dialogs.filter((name) => !name.includes("tabs-typed")))("hands in the option that was chosen: %s", (name) => {
  const screen = recorded(name);
  for (const { id, label } of question(screen)!.options) {
    const given = handedIn(screen, { options: [id], text: null })!;
    expect(given.length).toBeGreaterThan(0);
    expect(label.startsWith(given.replace(/ ✔$/, ""))).toBe(true);
  }
  expect(press(screen, { options: ["99"], text: null })).toBeNull();
  expect(press(screen, { options: [], text: null })).toBeNull();
});

it("hands in one's own words, alone and beside ticks", () => {
  for (const name of ["2.1.340-ask-one-50.ansi", "2.1.356-plan.txt", "2.1.340-ask-multi-120.ansi"]) {
    expect(handedIn(recorded(name), { options: [], text: "only on Friday" })).toBe("only on Friday");
  }
  expect(handedIn(recorded("2.1.340-ask-multi-120.ansi"), { options: ["1", "3"], text: "docs" })).toBe("Lint, Unit, docs");
  expect(handedIn(recorded("2.1.356-approve-bash.txt"), { options: [], text: "only on Friday" })).toBeNull();
});

it("leaves alone what somebody typed into the dialog in the terminal", () => {
  expect(handedIn(recorded("2.1.340-ask-one-typed-120.ansi"), { options: [], text: "onlythenewestmonth" })).toBeNull();
  for (const answer of [{ options: ["2"], text: null }, { options: [], text: "others" }]) expect(press(recorded("2.1.340-ask-tabs-typed-120.ansi"), answer)).toBeNull();
});

it("takes an answered dialog, or one that is only quoted, for none", () => {
  const screen = recorded("2.1.356-approve-bash.txt").trimEnd();
  for (const gap of ["\n", "\n\n"]) expect(question(`${screen}${gap}● Done. The tests pass.\n`)).toBeNull();
  const box = `${"─".repeat(119)}\n❯ \n${"─".repeat(119)}\n  ? for shortcuts\n`;
  expect(question(`${screen}\n\n${box}`)).toBeNull();
});
