import { expect, it } from "bun:test";
import { type Lines, linesAfter, newIn } from "./lines.ts";
import type { Json } from "./jsonl.ts";

const after = (...edits: Json[]): { added: number; removed: number } | null => {
  let lines: Lines | null | undefined;
  for (const edit of edits) lines = linesAfter(lines, edit);
  return lines ? { added: newIn(lines), removed: lines.gone } : null;
};

it("counts the lines of a file as they are after several edits, and not each edit by itself", () => {
  const all = "one\ntwo\nthree\n";
  expect(after({ added: "a", all })).toEqual({ added: 3, removed: 0 });
  expect(after({ added: "a", all: "one\ntwo" })).toEqual({ added: 2, removed: 0 });
  expect(after({ added: "a", all: "" })).toEqual({ added: 0, removed: 0 });
  // a line of a new file that changes is one new line, and one that goes again was never there
  expect(after({ added: "a", all }, { patch: "@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n" }, { patch: "@@ -2,2 +2 @@\n-2\n three\n" })).toEqual({ added: 2, removed: 0 });
  // the second patch counts its lines as the first has left them
  expect(after({ patch: "@@ -10,0 +11,2 @@\n+new\n+too\n@@ -20 +21,0 @@\n-old\n" }, { patch: "@@ -12 +12 @@\n-too\n+as well\n@@ -30,2 +30 @@\n-older\n-oldest\n+both\n" })).toEqual({ added: 3, removed: 3 });
  // one that goes takes along what the turn had put into it, and one that comes in its place is new
  expect(after({ patch: "@@ -1,0 +2 @@\n+new\n" }, { deleted: "a", all: "one\nnew\ntwo\n" })).toEqual({ added: 0, removed: 2 });
  expect(after({ deleted: "a", all }, { added: "a", all: "anew\n" })).toEqual({ added: 1, removed: 3 });
});

it("says nothing of a file as soon as something about it is not told", () => {
  const patch = "@@ -1 +1 @@\n-a\n+b\n", known = { added: 1, removed: 1 };
  expect(after({ patch })).toEqual(known);
  expect(after({ patch }, {}, { patch })).toBeNull();
  // Claude Code leaves the parts out where they took it too long
  expect(after({ patch: [] })).toBeNull();
  expect(after({ patch: [{}] })).toBeNull();
  expect(after({ patch: "Binary files a and b differ\n" })).toBeNull();
  // a command wrote it anew, or changed how long it is
  expect(after({ patch }, { added: "a", all: "b\n" })).toBeNull();
  expect(after({ added: "a", all: "b\n" }, { patch: "@@ -9 +9 @@\n-a\n+b\n" })).toBeNull();
});

it("knows after any edits which lines are new and which are gone", () => {
  let seed = 46;
  const below = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 2_147_483_648 * n); };
  for (let turn = 0; turn < 200; turn++) {
    const before = Array.from({ length: below(40) + 1 }, (_, i) => `old ${i}`);
    let file = before, lines: Lines | null | undefined, inParts: Lines | null | undefined;
    for (let edit = 0; edit < 6; edit++) {
      const now: string[] = [], parts: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[] = [];
      for (let at = 0; at < file.length;) {
        const kept = file.slice(at, at + below(12) + 1), gone = file.slice(at + kept.length, at + kept.length + below(4)), come = Array.from({ length: below(4) }, (_, i) => `new ${turn}.${edit}.${at}.${i}`);
        now.push(...kept);
        // with the line above it, as the programs write it
        if (gone.length + come.length > 0) parts.push({ oldStart: at + kept.length, oldLines: 1 + gone.length, newStart: now.length, newLines: 1 + come.length, lines: [` ${now.at(-1)}`, ...gone.map((line) => `-${line}`), ...come.map((line) => `+${line}`)] });
        now.push(...come);
        at += kept.length + gone.length;
      }
      if (parts.length === 0) continue;
      const patch = parts.map(({ oldStart, oldLines, newStart, newLines, lines }) => `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@\n${lines.join("\n")}\n`).join("");
      [lines, inParts] = [linesAfter(lines, { patch }), linesAfter(inParts, { patch: parts })];
      file = now;
    }
    expect(inParts).toEqual(lines);
    if (lines) expect({ added: newIn(lines), removed: lines.gone }).toEqual({ added: file.filter((line) => line.startsWith("new")).length, removed: before.filter((line) => !file.includes(line)).length });
  }
});
