import { afterEach, expect, test } from "bun:test";
import { act } from "react";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { askMoveProgress, takeMoveProgress } from "../lib/moveProgressRequest.ts";
import { actUntil } from "../lib/page.fixture.ts";
import { button, dialog, openMovePage, text, type MovePage } from "./RuntimeMove.fixture.ts";

const waiting: MovePlanResponse = {
  available: true,
  plan: { workspaces: [], panes: [{ pane_id: "p1", cwd: "/w/one", name: null, verdict: { kind: "busy", agent: "claude", reason: "agent_working", command: null } }], ready: false, revision: "r" },
  status: { state: "waiting", revision: "r" },
};
let rows: MovePage | undefined;
afterEach(async () => { takeMoveProgress(); await rows?.close(); rows = undefined; });

test("a move the suggestion started opens its dialog, with the wait's Cancel, as Settings opens, once", async () => {
  rows = openMovePage({ answer: () => waiting });
  askMoveProgress();
  await rows.render();
  await actUntil(() => dialog() !== null);
  expect(button("Cancel")).not.toBeNull();
  expect(takeMoveProgress()).toBe(false);
});

test("Settings opened on its own shows the row alone; the request made while it is open opens the dialog", async () => {
  rows = openMovePage({ answer: () => waiting });
  await rows.render();
  await actUntil(() => button("Waiting…") !== null);
  expect(dialog()).toBeNull();
  await act(async () => { askMoveProgress(); });
  await actUntil(() => dialog() !== null);
  expect(text()).toContain("Cancel");
});
