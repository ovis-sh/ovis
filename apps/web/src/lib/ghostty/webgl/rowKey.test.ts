import { expect, test } from "bun:test";
import { rowKey } from "./rows.ts";

const run = (cells: { text: string; wide: boolean }[]) => [{ x: 0, fg: null, bg: null, flags: 0, cells }];

test("rows that draw differently never share a key, whatever their cells' text holds", () => {
  // two cells, or one cell whose text runs the two together with the separator between them
  const two = rowKey(run([{ text: "a", wide: false }, { text: "b", wide: false }]));
  const one = rowKey(run([{ text: "a\u0004b", wide: false }]));
  expect(two).not.toBe(one);
  // a wide cell and a narrow one with the same text
  expect(rowKey(run([{ text: "한", wide: true }]))).not.toBe(rowKey(run([{ text: "한", wide: false }])));
});

test("rows that draw alike share a key, so a scrolled row keeps its slot", () => {
  expect(rowKey(run([{ text: "a", wide: false }]))).toBe(rowKey(run([{ text: "a", wide: false }])));
});
