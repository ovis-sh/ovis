import { expect, it } from "bun:test";
import { Entity, known } from "./v1.ts";

it("reads what it knows of a newer PC's message and passes over the rest", () => {
  const pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "shop", folder: "/shop" } as const;
  expect(known(Entity, [{ kind: "weather", id: "1" }, { ...pane, mood: "good" }, { ...pane, status: "dancing" }])).toEqual([pane]);
});
