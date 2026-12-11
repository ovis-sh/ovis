import { expect, test } from "bun:test";
import { selectionSpans, shownCells } from "./cells.ts";

test("a cell inside the grid shows all its columns", () => {
  expect(shownCells(0, 1, 80)).toBe(1);
  expect(shownCells(78, 2, 80)).toBe(2);
});

test("a wide cell that starts on the last column shows the half that fits, as the DOM rows clip it", () => {
  expect(shownCells(79, 2, 80)).toBe(1);
});

test("a grid row's selected cells give up their backgrounds over the selection, as the DOM rows paint them", () => {
  expect(selectionSpans(3, [2, 9])).toEqual({ rect: [2, 9], cells: [2, 9] });
  expect(selectionSpans(0, null)).toEqual({ rect: null, cells: null });
});

test("the row over the first shows its strip of the selection under cells painted unselected, as the DOM edge row is", () => {
  expect(selectionSpans(-1, [0, 5])).toEqual({ rect: [0, 5], cells: null });
});

test("a cell past the grid's last column shows nothing", () => {
  expect(shownCells(80, 1, 80)).toBe(0);
  expect(shownCells(81, 2, 80)).toBe(0);
});
