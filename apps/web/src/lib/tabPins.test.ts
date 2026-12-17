import { describe, expect, it } from "bun:test";
import { MAX_TAB_PINS, movedTabPins, pinnedFirst, pinnedTabIds, sanitizeTabPins, tabPinKey, toggleTabPin, withoutTabPins } from "./tabPins.ts";

const pane = (tab_id: string, terminal_id: string) => ({ tab_id, terminal_id });
const pinned = (keys: readonly string[], machineId: string, panes: readonly { tab_id: string; terminal_id: string }[]): string[] => [...pinnedTabIds(keys, machineId, panes)].sort();

describe("a pinned tab's key", () => {
  it("tells a PC, a tab and a terminal apart whatever characters their ids hold", () => {
    expect(tabPinKey("local", "a|b", "t")).not.toBe(tabPinKey("local", "a", "b|t"));
    expect(tabPinKey("pc:1", "tab", "t")).not.toBe(tabPinKey("pc", "1:tab", "t"));
    expect(tabPinKey("local", "w1:t2", "term")).toBe(tabPinKey("local", "w1:t2", "term"));
  });
});

describe("which tabs are pinned", () => {
  const panes = [pane("t1", "term-1"), pane("t2", "term-2"), pane("t3", "term-3")];

  it("pins a tab on its own PC only", () => {
    const keys = toggleTabPin([], "local", "t2", panes);
    expect(pinned(keys, "local", panes)).toEqual(["t2"]);
    expect(pinned(keys, "desk", panes)).toEqual([]);
  });

  it("unpins with a second toggle", () => {
    const keys = toggleTabPin(toggleTabPin([], "local", "t2", panes), "local", "t2", panes);
    expect(keys).toEqual([]);
  });

  it("gives a new tab that takes a closed tab's id no pin", () => {
    const keys = toggleTabPin([], "local", "t3", panes);
    const reused = [pane("t1", "term-1"), pane("t3", "term-9")];
    expect(pinned(keys, "local", reused)).toEqual([]);
  });

  it("keeps a split tab pinned while any pane it was pinned with is left", () => {
    const split = [pane("t1", "term-1"), pane("t1", "term-2"), pane("t2", "term-3")];
    const keys = toggleTabPin([], "local", "t1", split);
    expect(pinned(keys, "local", [pane("t1", "term-2"), pane("t2", "term-3")])).toEqual(["t1"]);
    expect(pinned(keys, "local", [pane("t1", "term-1"), pane("t1", "term-7"), pane("t2", "term-3")])).toEqual(["t1"]);
    expect(pinned(keys, "local", [pane("t1", "term-7"), pane("t2", "term-3")])).toEqual([]);
  });

  it("unpins every pane's key of a split tab at once", () => {
    const split = [pane("t1", "term-1"), pane("t1", "term-2")];
    expect(toggleTabPin(toggleTabPin([], "local", "t1", split), "local", "t1", split)).toEqual([]);
  });

  it("pins by the tab alone where its panes name no terminal", () => {
    const unnamed = [pane("t1", ""), pane("t2", "")];
    const keys = toggleTabPin([], "local", "t1", unnamed);
    expect(pinned(keys, "local", unnamed)).toEqual(["t1"]);
    expect(pinned(keys, "local", [pane("t1", "term-late"), pane("t2", "")])).toEqual(["t1"]);
  });

  it("drops the keys of this PC's closed tabs at a toggle, and keeps another PC's", () => {
    const other = toggleTabPin([], "desk", "t9", [pane("t9", "term-9")]);
    const before = toggleTabPin(toggleTabPin(other, "local", "t1", panes), "local", "t3", panes);
    const after = toggleTabPin(before, "local", "t2", [pane("t1", "term-1"), pane("t2", "term-2")]);
    expect(pinned(after, "local", panes)).toEqual(["t1", "t2"]);
    expect(pinned(after, "desk", [pane("t9", "term-9")])).toEqual(["t9"]);
    expect(after).toHaveLength(3);
  });

  it("keeps the newest pins when a toggle would pass the limit", () => {
    const many = Array.from({ length: MAX_TAB_PINS + 5 }, (_, index) => pane(`t${index}`, `term-${index}`));
    let keys: string[] = [];
    for (const entry of many) keys = toggleTabPin(keys, "local", entry.tab_id, many);
    expect(keys).toHaveLength(MAX_TAB_PINS);
    expect(pinnedTabIds(keys, "local", many).has(`t${MAX_TAB_PINS + 4}`)).toBe(true);
    expect(pinnedTabIds(keys, "local", many).has("t0")).toBe(false);
  });
});

describe("a pin that follows its tab", () => {
  const panes = [pane("t1", "term-1"), pane("t2", "term-2")];

  it("leaves with the tab's own close", () => {
    const keys = toggleTabPin(toggleTabPin([], "local", "t1", panes), "local", "t2", panes);
    expect(pinned(withoutTabPins(keys, "local", "t1"), "local", panes)).toEqual(["t2"]);
    expect(withoutTabPins(keys, "desk", "t1")).toEqual(keys);
  });

  it("goes with a tab that another workspace takes under a new id", () => {
    const keys = toggleTabPin([], "local", "t1", panes);
    const moved = movedTabPins(keys, "local", "t1", "w2:t5");
    expect(pinned(moved, "local", [pane("w2:t5", "term-1"), pane("t2", "term-2")])).toEqual(["w2:t5"]);
    expect(pinned(moved, "local", panes)).toEqual([]);
    expect(movedTabPins(keys, "local", "t2", "w2:t5")).toEqual(keys);
  });
});

describe("the row with pinned tabs first", () => {
  const tabs = ["t1", "t2", "t3", "t4"].map((tab_id) => ({ tab_id }));
  const ids = (row: readonly { tab_id: string }[]): string[] => row.map((tab) => tab.tab_id);

  it("draws the pinned tabs first, each group in the order it had", () => {
    expect(ids(pinnedFirst(tabs, new Set(["t4", "t2"])))).toEqual(["t2", "t4", "t1", "t3"]);
    expect(ids(pinnedFirst(tabs, new Set()))).toEqual(["t1", "t2", "t3", "t4"]);
    expect(ids(pinnedFirst(tabs, new Set(["t1", "t2", "t3", "t4"])))).toEqual(["t1", "t2", "t3", "t4"]);
  });
});

describe("the pins a stored setting holds", () => {
  it("keeps well-formed keys once each, and nothing else", () => {
    const key = tabPinKey("local", "t1", "term-1");
    expect(sanitizeTabPins([key, key, 3, "", "no-separators", "a|b", "|t|x", "pc||x", tabPinKey("desk", "t2", "")])).toEqual([key, tabPinKey("desk", "t2", "")]);
    expect(sanitizeTabPins("not a list")).toEqual([]);
    expect(sanitizeTabPins(undefined)).toEqual([]);
  });

  it("keeps the newest keys of a list past the limit", () => {
    const keys = Array.from({ length: MAX_TAB_PINS + 3 }, (_, index) => tabPinKey("local", `t${index}`, "x"));
    expect(sanitizeTabPins(keys)).toEqual(keys.slice(3));
  });
});
