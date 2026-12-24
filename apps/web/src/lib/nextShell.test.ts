import { expect, it } from "bun:test";
import { nextPane } from "./nextShell.ts";

const PC = "a".repeat(32), OTHER = "b".repeat(32);

it("knows a pane of today's address on the new screens, whichever PC it is on", () => {
  expect(nextPane(PC, "local", "w1:p2")).toBe(`/pc/${PC}/pane/w1%3Ap2`);
  expect(nextPane(PC, `shell-pc-${OTHER}`, "w1:p2", "terminal")).toBe(`/pc/${OTHER}/pane/w1%3Ap2/terminal`);
  // one that the page's PC reaches, and no device of its own
  expect(nextPane(PC, "build-box", "p1")).toBe(`/pc/${PC}/pc/build-box/pane/p1`);
});
