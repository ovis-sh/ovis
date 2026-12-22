import { afterEach, beforeEach, expect, it } from "bun:test";
import { createElement } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { DEFAULT_ALERTS } from "../../../../packages/protocol/notify-policy.ts";
import type { HerdrPane, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { onDroplet, type QueuedDroplet } from "./droplet.ts";
import { openPage, type Page } from "./page.fixture.ts";
import type { Settings } from "./settings-model.ts";
import { useAlertSignals } from "./useAlertSignals.ts";

let page: Page;
let cards: QueuedDroplet[];
let stopCards: () => void;
beforeEach(() => {
  page = openPage();
  cards = [];
  stopCards = onDroplet((card) => { cards.push(card); });
});
afterEach(async () => {
  stopCards();
  await page.close();
});

it.each(["local", "pc-2"])("shows a card for the end of a terminal an agent ran in, and none for a plain shell's, on the PC %s", async (from) => {
  let signals!: ReturnType<typeof useAlertSignals>;
  const ref = <T>(current: T) => ({ current });
  const params = {
    locked: false, settings: { alertSound: false } as Settings, selectionRef: ref({ machineId: "local", paneId: null }), drawerOpenRef: ref(false), splitRef: ref(null), splitShownRef: ref(false),
    machinesRef: ref([]), alertsRef: ref(DEFAULT_ALERTS), alertsOnRef: ref(true), pushOnRef: ref(true), statusRef: ref(new Map()), turnStartRef: ref(new Map()), lastTurnRef: ref(new Map()), alertSoundRef: ref(false),
  } as unknown as Parameters<typeof useAlertSignals>[0];
  function Harness() { signals = useAlertSignals(params); return null; }
  await page.render(createElement(Harness));

  const pane = (pane_id: string, agent: string | null) => ({ pane_id, terminal_id: `term_${pane_id}`, workspace_id: "w1", tab_id: "w1:t1", agent, agent_status: "unknown", terminal_title: pane_id }) as unknown as HerdrPane;
  const desk = (...panes: HerdrPane[]) => ({ id: from, name: "Desk", snapshot: { workspaces: [], tabs: [], panes } }) as unknown as Machine;
  const roster = (machine: Machine) => { if (from === "local") signals.onRoster([machine]); else signals.onPcRoster(machine); };
  roster(desk(pane("shell", null), pane("agent", "claude")));
  // the agent quit, and its shell is what ends
  const now = desk(pane("shell", null), pane("agent", null));
  roster(now);
  for (const pane_id of ["shell", "agent"]) signals.onPaneExited(now, { type: "pane-exited", pane_id } as Extract<ServerMessage, { type: "pane-exited" }>, ref(() => undefined));
  expect(cards.map((card) => [card.paneId, card.kind])).toEqual([["agent", "ended"]]);

  // and one more that moved to another workspace after its agent quit: its new ID is all the next roster lists
  roster(desk(pane("before", "claude")));
  roster(desk(pane("before", null)));
  signals.onAlertPaneMoved(from, "before", "after");
  const moved = desk({ ...pane("after", null), terminal_id: "term_before" });
  roster(moved);
  signals.onPaneExited(moved, { type: "pane-exited", pane_id: "after" } as Extract<ServerMessage, { type: "pane-exited" }>, ref(() => undefined));
  expect(cards.map((card) => card.paneId)).toEqual(["agent", "after"]);
});
