import { expect, test } from "bun:test";
import { LOCAL_MACHINE, paneStorageId } from "../../../packages/protocol/machines.ts";
import type { SharedPreferences } from "../../../packages/protocol/preferences.ts";
import { carryMoved } from "./moved-panes.ts";

test("a pane stays muted under the id it gets, and no other is by that", () => {
  const far = paneStorageId("far", "w1:p1"), kept: SharedPreferences = { revision: 1, settings: {}, muted_panes: ["w1:p1", far, "w3:p1"] };
  const carry = (pc: string, from: string, to: string) => { carryMoved({ get: () => kept, set: ({ muted_panes }) => { kept.muted_panes = muted_panes!; } }, pc, from, to); return kept.muted_panes; };
  expect(carry(LOCAL_MACHINE, "w1:p1", "w2:p5")).toEqual(["w2:p5", far, "w3:p1"]);
  expect(carry("far", "w1:p1", "w2:p5")).toEqual(["w2:p5", paneStorageId("far", "w2:p5"), "w3:p1"]);
  // one that is not muted takes an id that a muted one had
  expect(carry(LOCAL_MACHINE, "w1:p2", "w3:p1")).toEqual(["w2:p5", paneStorageId("far", "w2:p5")]);
});
