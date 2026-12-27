import { expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { ApiError } from "@ovis/sdk/host";
import * as api from "./api.ts";
import { layoutActions } from "./layoutActions.ts";
import { openPage } from "./page.fixture.ts";
import { useLayoutNotice, useLayoutRefused } from "./useLayoutNotice.ts";

it("shows a split shortcut's conflict without opening another shell", async () => {
  const page = openPage();
  const detail = "The shell started but its placement changed.";
  const split = spyOn(api, "splitPane").mockRejectedValue(new ApiError("/api/pane/split", 409, detail, "layout_not_saved"));
  function Probe() {
    const { layoutNotice, setLayoutNotice } = useLayoutNotice();
    const { splitPane } = layoutActions({
      selectedPaneId: "t1", paneSplits: true, offer: { split: true, arrange: true },
      selection: { current: { machineId: "desk", paneId: "t1", generation: 1 } },
      roster: { current: null }, load() {}, selectPane() {},
      layoutRefused: useLayoutRefused(setLayoutNotice, key => key),
    });
    return createElement("button", { onClick: () => splitPane?.("down") }, layoutNotice);
  }
  try {
    await page.render(createElement(Probe));
    const button = page.window.document.querySelector("button");
    await act(async () => { button?.click(); });
    expect(button?.textContent).toBe(detail);
    expect(split).toHaveBeenCalledTimes(1);
  } finally {
    split.mockRestore();
    await page.close();
  }
});

it("stops evening out when a pane closes or splits in the tab between two ratio calls", async () => {
  const rect = { x: 0, y: 0, width: 120, height: 40 };
  const layout = { tab_id: "w1:t1", workspace_id: "w1", focused_pane_id: "t1", zoomed: false, area: rect,
    panes: [{ pane_id: "t1" }, { pane_id: "t2" }, { pane_id: "t3" }],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.3, rect }, { id: "split_1_0", direction: "down", ratio: 0.3, rect }] };
  const roster = { current: {
    panes: [{ pane_id: "t1", tab_id: "w1:t1" }, { pane_id: "t2", tab_id: "w1:t1" }, { pane_id: "t3", tab_id: "w1:t1" }],
    layouts: [layout],
  } } as unknown as Parameters<typeof layoutActions>[0]["roster"];
  // another client closes t2 while the first ratio is on its way: split_1_0 now names another split, or none
  const ratio = spyOn(api, "setSplitRatio").mockImplementation(async () => {
    (roster.current as { layouts: unknown[] }).layouts = [{ ...layout, panes: [{ pane_id: "t1" }, { pane_id: "t3" }], splits: [layout.splits[0]] }];
  });
  let loads = 0;
  try {
    const { evenOutPanes } = layoutActions({
      selectedPaneId: "t1", paneSplits: true, offer: { split: true, arrange: true },
      selection: { current: { machineId: "desk", paneId: "t1", generation: 1 } },
      roster, load() { loads += 1; }, selectPane() {}, layoutRefused() {},
    });
    await act(async () => { evenOutPanes?.(); });
    expect(ratio.mock.calls).toEqual([["w1:t1", [], 0.5, "desk"]]);
    expect(loads).toBe(1);
  } finally {
    ratio.mockRestore();
  }
});

it("evens out the selected pane's tab through one ratio call per uneven split, on that pane's PC", async () => {
  const ratio = spyOn(api, "setSplitRatio").mockResolvedValue(undefined);
  const rect = { x: 0, y: 0, width: 120, height: 40 };
  const roster = { current: {
    panes: [{ pane_id: "t1", tab_id: "w1:t1" }, { pane_id: "t2", tab_id: "w1:t1" }, { pane_id: "t3", tab_id: "w1:t1" }],
    layouts: [{ tab_id: "w1:t1", workspace_id: "w1", focused_pane_id: "t1", zoomed: false, area: rect, panes: [],
      splits: [{ id: "split_0_root", direction: "down", ratio: 0.5, rect }, { id: "split_1_1", direction: "down", ratio: 0.5, rect }] }],
  } } as unknown as Parameters<typeof layoutActions>[0]["roster"];
  let loads = 0;
  try {
    const { evenOutPanes } = layoutActions({
      selectedPaneId: "t1", paneSplits: true, offer: { split: true, arrange: true },
      selection: { current: { machineId: "desk", paneId: "t1", generation: 1 } },
      roster, load() { loads += 1; }, selectPane() {}, layoutRefused() {},
    });
    await act(async () => { evenOutPanes?.(); });
    expect(ratio.mock.calls).toEqual([["w1:t1", [], 1 / 3, "desk"]]);
    expect(loads).toBe(1);
    expect(layoutActions({
      selectedPaneId: "t1", paneSplits: true, offer: { split: true, arrange: false },
      selection: { current: { machineId: "desk", paneId: "t1", generation: 1 } },
      roster, load() {}, selectPane() {}, layoutRefused() {},
    }).evenOutPanes).toBeNull();
  } finally {
    ratio.mockRestore();
  }
});
