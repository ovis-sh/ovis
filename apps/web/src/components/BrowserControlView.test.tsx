import { afterEach, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import type { ControlState, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { BrowserControlBar, BrowserControlView } from "./BrowserControlView.tsx";
import { DocPanel } from "./DocPanel.tsx";
import { WebPanel } from "./WebPanel.tsx";

let page: Page;
let restore: () => void;
const pane = { pane_id: "p", tab_id: "t", workspace_id: "w", terminal_id: "term", revision: 1, focused: true, agent_status: "idle" } as HerdrPane;
const tabs = ["codex", "claude"].map(id => ({ id, reused: false, doc: { kind: "web" as const, url: "https://example.org/" + id, panelId: id } }));
const events: (PersonInput | string)[] = [];
const noop = () => {};
beforeEach(() => {
  page = openPage("http://localhost:7317/");
  events.length = 0;
  restore = stubGlobals({ MutationObserver: page.window.MutationObserver, ResizeObserver: page.window.ResizeObserver, CSS: page.window.CSS });
  Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
});
afterEach(async () => { await page.close(); restore(); });

function draw(active: string, holder: "agent" | "person" = "agent", disabled = false, loaded = true) {
  return page.render(<SettingsProvider>
    <DocPanel pane={pane} panel={{ active, tabs, ratio: 0.5, terminalId: "term", tabId: "t" }} machineName="Desk"
      shown reachable editable={false} watching={disabled} onOpenFile={noop} onPopup={noop}
      renderPage={({ url, panelId }, close) => {
        const state: ControlState = {
          seq: 1, frame: loaded ? { data: "data:image/jpeg;base64,AA==", width: 1280, height: 800 } : null,
          control: { panel_id: panelId!, machine_id: "local", runs_in: "pc", profile: "agent", agent: pane, holder,
            target_id: "view-" + panelId, started_at: 42, url, title: "Demo", last_action: { by: "agent", kind: "read", at: 43 } },
        };
        const input = (given: PersonInput) => { events.push(given); };
        return <WebPanel url={url} frame={null} onClose={close}
          controls={<BrowserControlBar state={state} onInput={input} onHandBack={() => events.push("return-" + panelId)}
            agent={panelId} facts={{ address: url, agent: true, pc: "Desk", forwarded: false, tab: null }} disabled={disabled} />}
          notice={<BrowserControlView state={state} onInput={input} disabled={disabled} />} />;
      }} />
  </SettingsProvider>);
}

const toggle = () => page.one<HTMLButtonElement>(".doc-panel-head .browser-control-toggle");
it("keeps one agent mark and one control button in the selected tab's header while other pages stay mounted", async () => {
  await draw("codex");
  expect(page.container.querySelector(".file-viewer-toolbar")).toBeNull();
  expect(page.container.querySelector(".doc-panel-head .agent-mark.codex")).not.toBeNull();
  expect(toggle().getAttribute("aria-label")).toBe("Take control");
  await act(async () => toggle().click());
  expect(events).toEqual([{ kind: "take-over", target_id: "view-codex", started_at: 42 }]);
  await draw("claude", "person");
  expect(page.container.querySelectorAll(".browser-control-page")).toHaveLength(2);
  expect(page.container.querySelectorAll(".browser-control-toggle")).toHaveLength(1);
  expect(page.container.querySelector(".doc-panel-head .agent-mark.claude")).not.toBeNull();
  expect(toggle().getAttribute("aria-label")).toBe("Let the agent continue");
  await act(async () => toggle().click());
  expect(events.at(-1)).toBe("return-claude");
  await draw("codex");
  expect(page.container.querySelectorAll(".browser-control-status")).toHaveLength(1);
  expect(page.container.querySelector(".doc-panel-head .agent-mark.claude")).toBeNull();
});

it("does not request control while watching or before the first frame", async () => {
  for (const watching of [true, false]) {
    await draw("codex", "agent", watching, watching);
    expect(toggle().disabled).toBe(true);
    await act(async () => toggle().click());
  }
  expect(events).toEqual([]);
});
