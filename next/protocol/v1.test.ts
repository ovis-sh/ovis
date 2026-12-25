import { expect, it } from "bun:test";
import { type Entry, Entity, known, limitIn } from "./v1.ts";

it("reads what it knows of a newer PC's message and passes over the rest", () => {
  const pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "shop", folder: "/shop" } as const;
  expect(known(Entity, [{ kind: "weather", id: "1" }, { ...pane, mood: "good" }, { ...pane, status: "dancing" }])).toEqual([pane]);
});

it("tells the limit a chat ends with, past what its program notes, and none after a word, a stop, an answer or another error", () => {
  const limit = { type: "note", id: "l", at: 1, text: "You've hit your limit", failed: true, limit: { opens: 2 } } as const, note = (more: object): Entry => ({ type: "note", id: "n", at: 2, text: "", ...more });
  for (const last of [note({}), note({ of: "task" }), note({ of: "summary" }), { type: "files", id: "f", at: 2, changed: ["a.ts"] }] satisfies Entry[]) expect(limitIn([limit, last])).toEqual(limit);
  // Pi writes a turn that somebody stopped down as one that failed
  for (const last of [note({ of: "stop" }), note({ of: "session" }), note({ failed: true, text: "Operation aborted" }), { type: "user", id: "u", at: 2, text: "Go on", files: [] }, { type: "text", id: "t", at: 2, text: "Done" }] satisfies Entry[]) expect(limitIn([limit, last])).toBeUndefined();
});
