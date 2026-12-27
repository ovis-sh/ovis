import { describe, expect, it } from "bun:test";
import type { PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";
import { evenRatios } from "./evenOut.ts";

type PaneLayoutSplit = PaneLayoutSnapshot["splits"][number];

const rect = { x: 0, y: 0, width: 120, height: 40 };
const split = (id: string, direction: "right" | "down", ratio: number): PaneLayoutSplit => ({ id, direction, ratio, rect });
const layout = (splits: PaneLayoutSplit[]): PaneLayoutSnapshot => ({
  area: rect, focused_pane_id: "p1", panes: [], splits, tab_id: "w1:t1", workspace_id: "w1", zoomed: false,
});

describe("evenRatios", () => {
  it("gives a stack of panes made by splitting one pane over and over an equal share each", () => {
    // ovis-test after four splits down of its first pane: 20, 3, 2, 5 and 10 rows of 40
    const stack = layout([split("split_0_root", "down", 0.5), split("split_1_1", "down", 0.5), split("split_2_10", "down", 0.5), split("split_3_100", "down", 0.5)]);
    expect(evenRatios(stack)).toEqual([
      { path: [], ratio: 1 / 5 },
      { path: [true], ratio: 3 / 4 },
      { path: [true, false], ratio: 2 / 3 },
    ]);
  });

  it("evens a run of columns made by splitting one pane right three times", () => {
    const columns = layout([split("split_0_root", "right", 0.5), split("split_1_0", "right", 0.5), split("split_2_00", "right", 0.5)]);
    expect(evenRatios(columns)).toEqual([
      { path: [], ratio: 3 / 4 },
      { path: [false], ratio: 2 / 3 },
    ]);
  });

  it("counts a nested run across the split by its widest part, so a grid stays a grid", () => {
    const grid = layout([split("split_0_root", "down", 0.3), split("split_1_0", "right", 0.5), split("split_1_1", "right", 0.7)]);
    expect(evenRatios(grid)).toEqual([{ path: [], ratio: 0.5 }, { path: [true], ratio: 0.5 }]);
    const beside = layout([split("split_0_root", "right", 0.2), split("split_1_1", "down", 0.5), split("split_2_11", "down", 0.5)]);
    expect(evenRatios(beside)).toEqual([{ path: [], ratio: 0.5 }, { path: [true], ratio: 1 / 3 }]);
  });

  it("leaves splits that are already even, and asks nothing of a tab of one pane", () => {
    expect(evenRatios(layout([split("split_0_root", "right", 0.5)]))).toEqual([]);
    expect(evenRatios(layout([split("split_0_root", "right", 0.502)]))).toEqual([]);
    expect(evenRatios(layout([]))).toEqual([]);
  });

  it("keeps each ratio inside the 0.1 to 0.9 herdr accepts", () => {
    const ids = ["root", "1", "11", "111", "1111", "11111", "111111", "1111111", "11111111", "111111111", "1111111111"];
    const long = layout(ids.map((path, depth) => split(`split_${depth}_${path}`, "down", 0.5)));
    expect(evenRatios(long)[0]).toEqual({ path: [], ratio: 0.1 });
  });
});
