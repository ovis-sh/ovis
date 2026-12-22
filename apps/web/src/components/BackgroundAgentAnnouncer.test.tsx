import { afterEach, beforeEach, expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { DEFAULT_ALERTS, type AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import { setPaneMutes } from "../lib/paneMutes.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BackgroundAgentAnnouncer } from "./BackgroundAgentAnnouncer.tsx";

let page: Page;
beforeEach(() => {
  page = openPage();
  page.setGlobals({ requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; }, cancelAnimationFrame() {} });
});
afterEach(async () => {
  setPaneMutes([]);
  await page.close();
});

const roster = (status: string): Machine[] => [{
  id: "local", name: "Desk", state: "connected",
  snapshot: { workspaces: [{ workspace_id: "w1", label: "api" }], tabs: [], panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", agent: "claude", agent_status: status, terminal_title: "build" }] },
} as unknown as Machine];

async function heard(status: string, prefs: AlertPrefs): Promise<string | null> {
  const alertsRef = { current: prefs };
  for (const now of ["working", status]) await page.render(<SettingsProvider>
    <BackgroundAgentAnnouncer machines={roster(now)} openMachineId="local" openPaneId={null} alertsRef={alertsRef} />
  </SettingsProvider>);
  return page.one(".agent-announcement").textContent;
}

it("says that a pane asks or finished", async () => {
  expect(await heard("blocked", DEFAULT_ALERTS)).toBe("build needs input in api");
  expect(await heard("done", DEFAULT_ALERTS)).toBe("build finished in api");
});

it("says nothing of a muted pane, a PC turned off or a kind not chosen", async () => {
  expect(await heard("blocked", { ...DEFAULT_ALERTS, input: false })).toBe("");
  expect(await heard("done", { ...DEFAULT_ALERTS, done: "off" })).toBe("");
  expect(await heard("blocked", { ...DEFAULT_ALERTS, pcs_off: ["Desk"] })).toBe("");
  setPaneMutes(["w1:p1"]);
  expect(await heard("blocked", DEFAULT_ALERTS)).toBe("");
});
