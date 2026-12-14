import { describe, expect, it } from "bun:test";
import type { PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";
import { layoutCells, previewSplitLayout } from "./layoutMap.ts";

const nestedLayout: PaneLayoutSnapshot = {
  tab_id: "t1",
  workspace_id: "w1",
  focused_pane_id: "p1",
  zoomed: false,
  area: { x: 0, y: 0, width: 100, height: 40 },
  panes: [
    { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } },
    { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 20 } },
    { pane_id: "p3", focused: false, rect: { x: 50, y: 20, width: 50, height: 20 } },
  ],
  splits: [
    { id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } },
    { id: "split_1_right", direction: "down", ratio: 0.5, rect: { x: 50, y: 0, width: 50, height: 40 } },
  ],
};

describe("previewSplitLayout", () => {
  it("projects a horizontal split drag onto both direct and nested panes and nested splits", () => {
    const next = previewSplitLayout(nestedLayout, "split_0_root", 0.3);
    const cells = Object.fromEntries(layoutCells(next).map((cell) => [cell.paneId, cell]));
    expect(cells["p1"]!.left).toBeCloseTo(0, 5);
    expect(cells["p1"]!.width).toBeCloseTo(30, 5);
    expect(cells["p2"]!.left).toBeCloseTo(30, 5);
    expect(cells["p2"]!.width).toBeCloseTo(70, 5);
    expect(cells["p3"]!.left).toBeCloseTo(30, 5);
    expect(cells["p3"]!.width).toBeCloseTo(70, 5);
    expect(next.splits[0]!.ratio).toBeCloseTo(0.3, 5);
    expect(next.splits[1]!.rect.x).toBeCloseTo(30, 5);
    expect(next.splits[1]!.rect.width).toBeCloseTo(70, 5);
  });

  it("clamps ratios to [0.1, 0.9] and leaves unrelated panes untouched on nested vertical drag", () => {
    const next = previewSplitLayout(nestedLayout, "split_1_right", 0.95);
    const cells = Object.fromEntries(layoutCells(next).map((cell) => [cell.paneId, cell]));
    expect(cells["p1"]!.height).toBeCloseTo(100, 5);
    expect(cells["p2"]!.height).toBeCloseTo(90, 5);
    expect(cells["p3"]!.top).toBeCloseTo(90, 5);
    expect(cells["p3"]!.height).toBeCloseTo(10, 5);
    expect(next.splits[1]!.ratio).toBeCloseTo(0.9, 5);
  });

  it("keeps integer-rounded pane seams flush across large ratio drags", () => {
    const rounded: PaneLayoutSnapshot = {
      tab_id: "t1",
      workspace_id: "w1",
      focused_pane_id: "p1",
      zoomed: false,
      area: { x: 0, y: 0, width: 1000, height: 40 },
      panes: [
        { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } },
        { pane_id: "p2", focused: false, rect: { x: 100, y: 0, width: 900, height: 40 } },
      ],
      splits: [
        { id: "split_0_root", direction: "right", ratio: 0.10049, rect: { x: 0, y: 0, width: 1000, height: 40 } },
      ],
    };
    const next = previewSplitLayout(rounded, "split_0_root", 0.9);
    const cells = Object.fromEntries(layoutCells(next).map((cell) => [cell.paneId, cell]));
    expect(cells["p1"]!.left + cells["p1"]!.width).toBeCloseTo(cells["p2"]!.left, 5);
    expect(cells["p2"]!.left + cells["p2"]!.width).toBeCloseTo(100, 5);
  });
});
