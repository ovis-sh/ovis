import { expect, it } from "bun:test";
import { join, misfit, type Shape, shapeOf } from "./shape.ts";

it("finds what an answer lost, and reads past what is new", () => {
  const shape = shapeOf({ panes: [{ pane_id: "w1:p1", agent_status: "idle", agent: "claude" }, { pane_id: "w1:p2", agent_status: "blocked" }], error: null });
  const told = (pane: object, error: unknown = null) => misfit(shape, { panes: [pane], error });
  expect(told({ pane_id: "w2:p3", agent_status: "blocked", added: 1 })).toBeNull();
  expect(told({ agent_status: "idle" })).toBe("the answer.panes[0] has no pane_id");
  expect(told({ pane_id: 3, agent_status: "idle" })).toBe("the answer.panes[0].pane_id is 3, not string");
  expect(told({ pane_id: "w2:p3", agent_status: "asking" })).toContain("not =idle");
  expect(told({ pane_id: "w2:p3", agent_status: "idle" }, "gone")).toBe('the answer.error is "gone", not null');
});

it("keeps two kinds of one list apart", () => {
  const parts: Shape = [{ kind: "text", text: "Hi" }, { kind: "tool", name: "Bash" }].map((part) => shapeOf(part)).reduce(join);
  expect(misfit(parts, { kind: "tool", name: "Read" })).toBeNull();
  expect(misfit(parts, { kind: "tool", text: "Hi" })).toContain("has no name");
});
