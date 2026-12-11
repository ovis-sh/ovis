import { expect, test } from "bun:test";
import type { DrawnRun } from "../renderer.ts";
import { rowHash, sameRuns } from "./rows.ts";

const run = (cells: { text: string; wide: boolean }[]) => [{ x: 0, fg: null, bg: null, flags: 0, cells }];

test("rows that draw differently are never the same, whatever their cells' text holds", () => {
  // two cells, or one cell whose text runs the two together
  expect(sameRuns(run([{ text: "a", wide: false }, { text: "b", wide: false }]), run([{ text: "ab", wide: false }]))).toBe(false);
  // a wide cell and a narrow one with the same text
  expect(sameRuns(run([{ text: "한", wide: true }]), run([{ text: "한", wide: false }]))).toBe(false);
  // the same cells in another colour, at another column, or a guess against a written row
  const a = run([{ text: "a", wide: false }]);
  expect(sameRuns(a, [{ ...a[0]!, fg: "#ff0000" }])).toBe(false);
  expect(sameRuns(a, [{ ...a[0]!, x: 1 }])).toBe(false);
  const guessed: DrawnRun = { ...a[0]!, predicted: true };
  expect(sameRuns(a, [guessed])).toBe(false);
  expect(sameRuns(a, null)).toBe(false);
});

test("a run's cell count never runs into the length of its colour", () => {
  const narrow = (text: string) => ({ text, wide: false });
  const a = [{ x: 0, fg: "0:10:zzzzz", bg: null, flags: 0, cells: [narrow(`N${"0:N".repeat(9)}0:`)] }];
  const b = [{ x: 0, fg: null, bg: null, flags: 0, cells: [narrow("zzzzz0:30:"), ...Array.from({ length: 10 }, () => narrow(""))] }];
  expect(sameRuns(a, b)).toBe(false);
});

test("rows that draw alike are the same and hash alike, so a scrolled row keeps its slot", () => {
  const a = run([{ text: "a", wide: false }]), b = run([{ text: "a", wide: false }]);
  expect(sameRuns(a, b)).toBe(true);
  expect(rowHash(a)).toBe(rowHash(b));
  expect(sameRuns(null, null)).toBe(true);
  expect(rowHash(null)).toBe(rowHash(null));
});

test("a hash spreads rows that differ in one cell", () => {
  const hashes = new Set(Array.from({ length: 200 }, (_, i) => rowHash(run([{ text: String.fromCharCode(0x41 + (i % 26)), wide: false }, { text: String(i), wide: false }]))));
  expect(hashes.size).toBe(200);
});
