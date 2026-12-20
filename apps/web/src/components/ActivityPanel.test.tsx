import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { act, createElement, useState } from "react";
import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import type { ControlState } from "../../../../packages/protocol/browser-control.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { browserPanels } from "../lib/browserPanels.ts";
import { docPanels } from "../lib/docPanels.ts";
import { host } from "../lib/host.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { useActivitySelection } from "../lib/useActivitySelection.ts";
import { ActivityPanel } from "./ActivityPanel.tsx";

let page: Page;
afterEach(async () => { await page.close(); mock.restore(); });

const snapshot = {
  herdr_lifetime: "runtime", workspaces: [{ workspace_id: "lab", label: "Shop" }, { workspace_id: "other" }],
  tabs: [{ tab_id: "a", workspace_id: "lab", label: "Delivery" }, { tab_id: "b", workspace_id: "other" }],
  panes: [{ pane_id: "worker", tab_id: "a", workspace_id: "lab", terminal_id: "tx", agent: "agy",
    agent_status: "blocked", agent_kind: "permission", agent_message: "Trust this folder?" },
  { pane_id: "shell", tab_id: "a", workspace_id: "lab", terminal_id: "ty", agent_status: "idle" },
  { pane_id: "far", tab_id: "b", workspace_id: "other", terminal_id: "tz", agent: "claude", agent_status: "idle" }],
  layouts: [], agents: [],
} as unknown as SessionSnapshot;
const address = { tab_id: "a", pane_id: "worker", terminal_id: "tx" };
const panel: BrowserPanel = { id: "shop-brow", machine_id: "local", profile: "agent", runs_in: "pc",
  url: "https://shop.test/account?token=hidden", owners: [address], opened_at: 1 };
const state: ControlState = { seq: 1, control: { panel_id: panel.id, machine_id: "local", agent: address,
  target_id: "session", holder: "agent", url: panel.url, profile: "agent", started_at: 1, title: "hidden", runs_in: "pc", last_action: null },
  frame: { data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 } };
const read = (paneId: string, text: string) => ({
  read: { pane_id: paneId, workspace_id: "lab", tab_id: "a", source: "visible", format: "text", text, revision: 1, truncated: false },
});
function prepare() {
  page = openPage();
  let hidden = false;
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  const opened: string[] = [];
  const render = (data = snapshot) => page.render(createElement(SettingsProvider, { children:
    createElement(ActivityPanel, { snapshot: data, current: "shell", workspace: "lab", dock: true, wide: true,
      onClose() {}, onSelect(id) { opened.push(id); } }) }));
  const show = (value: boolean) => act(async () => {
    hidden = !value;
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
  });
  const tap = (selector: string) => act(async () => { page.one<HTMLButtonElement>(selector).click(); });
  return { render, show, opened, tap };
}

it("shows agents and shells together without source filters and hides pixels with the document", async () => {
  const { render, show, opened, tap } = prepare();
  spyOn(browserPanels, "list").mockReturnValue([]);
  const readScreen = spyOn(host.http, "getJson").mockImplementation(async <T,>(path: string) => {
    const id = new URL(path, "http://localhost").searchParams.get("pane_id")!;
    return read(id, "<img onerror=bad()> " + id) as T;
  });
  await render();
  expect(readScreen).toHaveBeenCalledTimes(2);
  expect(page.container.textContent).toContain("Folder trust");
  expect(page.container.textContent).toContain("<img onerror=bad()> worker");
  expect(page.container.querySelector("img[onerror]")).toBeNull();
  expect(page.container.querySelector("[data-preview-filter]")).toBeNull();
  expect(opened).toEqual([]);
  expect(page.container.querySelectorAll("[data-pane-preview]")).toHaveLength(2);
  expect(page.container.textContent).toContain("shell");
  expect(page.container.textContent).not.toContain("far");
  await tap('[data-pane-preview="worker"]');
  expect(opened).toEqual(["worker"]);
  await show(false);
  expect(page.container.querySelectorAll("[data-pane-preview]")).toHaveLength(0);
  await show(true);
  expect(page.container.querySelectorAll("[data-pane-preview]")).toHaveLength(2);
});

it("one relay PC uses its own pane reads, browser controls and tab selection even if local IDs match", async () => {
  page = openPage();
  const machine = "paired-mac";
  const remote = { ...panel, machine_id: machine };
  const listed = spyOn(browserPanels, "list").mockImplementation(id => id === machine ? [remote] : [panel]);
  const own = spyOn(host.browser, "controlState");
  const requests = host.pcBrowser(machine);
  const frames = spyOn(requests, "controlState").mockResolvedValue(state);
  const forwarding = spyOn(browserPanels, "pcRequestsOf").mockImplementation(id => id === machine ? requests : null);
  const reads = spyOn(host.http, "getJson").mockImplementation(async <T,>(path: string) => {
    const id = new URL(path, "http://localhost").searchParams.get("pane_id")!;
    return read(id, "remote content") as T;
  });
  const picks: string[][] = [];
  function Connected() {
    const select = useActivitySelection("remote", null, (pc, id) => { picks.push([pc, id]); }, machine);
    return <ActivityPanel machineId={machine} snapshot={snapshot} current="worker" workspace="lab" dock wide onClose={() => {}} onSelect={select} />;
  }
  await page.render(<SettingsProvider><Connected /></SettingsProvider>);
  expect(listed.mock.calls.every(([id]) => id === machine)).toBe(true);
  expect(reads.mock.calls.length).toBeGreaterThan(0);
  expect(reads.mock.calls.every(([path]) => path.startsWith("/api/machines/paired-mac/pane/read?"))).toBe(true);
  expect(frames).toHaveBeenCalled();
  expect(own).not.toHaveBeenCalled();
  expect(page.container.querySelectorAll("[data-activity-pane]")).toHaveLength(2);
  expect(page.container.querySelectorAll(".activity-sample img")).toHaveLength(1);
  expect(page.container.querySelector("[data-activity-share]")).toBeNull();
  await act(async () => page.one<HTMLButtonElement>('[data-pane-preview="worker"]').click());
  expect(picks).toEqual([[machine, "worker"]]);
  forwarding.mockReturnValue(null);
  await act(async () => page.one<HTMLButtonElement>('[data-pane-preview="worker"]').click());
  expect(picks).toHaveLength(1);
  expect(own).not.toHaveBeenCalled();
});

it("drops late terminal output when another terminal takes the same pane", async () => {
  const { render } = prepare();
  spyOn(browserPanels, "list").mockReturnValue([]);
  const pending = Promise.withResolvers<ReturnType<typeof read>>();
  const screens = spyOn(host.http, "getJson").mockReturnValueOnce(pending.promise).mockResolvedValue(read("worker", "new screen"));
  await render();
  const signal = screens.mock.calls[0]?.[1]?.signal;
  await render({ ...snapshot, panes: snapshot.panes.map(p => p.pane_id === "worker" ? { ...p, terminal_id: "new" } : p) });
  expect(signal?.aborted).toBe(true);
  await act(async () => { pending.resolve(read("worker", "old screen")); });
  expect(page.container.textContent).toContain("new screen");
  expect(page.container.textContent).not.toContain("old screen");
});

it("displays only the verified page, hides URL details, and refuses navigation after a change of target", async () => {
  const { render, opened, tap } = prepare();
  spyOn(browserPanels, "list").mockReturnValue([panel, { ...panel, id: "away", machine_id: "other" }]);
  spyOn(host.http, "getJson").mockResolvedValue(read("worker", "terminal"));
  const frames = spyOn(host.browser, "controlState").mockImplementation(async (_id, _after, _signal, frame) =>
    frame ? state : { ...state, frame: null });
  const input = spyOn(host.browser, "input");
  const handBack = spyOn(host.browser, "handBack");
  await render();
  expect(page.container.querySelectorAll(".activity-sample img")).toHaveLength(1);
  expect(page.container.textContent).toContain("shop.test");
  expect(page.container.textContent).not.toContain("hidden");
  expect(frames.mock.calls.every(([id]) => id === panel.id)).toBe(true);
  frames.mockResolvedValue({ ...state, control: { ...state.control!, target_id: "replacement" } });
  await tap('[data-pane-preview="worker"]');
  expect(opened).toEqual([]);
  expect(page.one('[role="alert"]').textContent).toContain("moved or closed");
  expect(input).not.toHaveBeenCalled();
  expect(handBack).not.toHaveBeenCalled();
});

it("activates the precise document when two pages share a terminal, unless the owner changed", async () => {
  page = openPage();
  const second = { ...panel, id: "other-page", url: "https://news.test/" };
  spyOn(browserPanels, "list").mockReturnValue([panel, second]);
  spyOn(host.http, "getJson").mockResolvedValue(read("worker", "terminal"));
  spyOn(host.browser, "controlState").mockImplementation(async id => ({
    ...state, control: { ...state.control!, panel_id: id, target_id: id, url: id === panel.id ? panel.url : second.url },
  }));
  spyOn(docPanels, "of").mockReturnValue({
    tabs: [panel, second].map(p => ({ id: "tab-" + p.id, doc: { kind: "web", url: p.url, panelId: p.id }, reused: false })),
    active: "tab-" + second.id, ratio: 0.5, tabId: address.tab_id, terminalId: address.terminal_id,
  });
  const activate = spyOn(docPanels, "activate").mockImplementation(() => {});
  const selections: [string, string, boolean][] = [];
  let replacement = false;
  function Workspace() {
    const [owner, setOwner] = useState<typeof address | null>(null);
    const onSelect = useActivitySelection("lab", owner, (...args) => {
      selections.push(args);
      setOwner(replacement ? { ...address, terminal_id: "replacement" } : address);
    });
    return <ActivityPanel snapshot={snapshot} current={owner?.pane_id ?? null} workspace="lab" dock wide onClose={() => {}} onSelect={onSelect} />;
  }
  await page.render(<SettingsProvider><Workspace /></SettingsProvider>);
  expect(page.container.querySelectorAll("[data-activity-pane]")).toHaveLength(2);
  expect(page.container.querySelectorAll('[data-activity-pane="worker"] .activity-title')).toHaveLength(1);
  const tiles = page.container.querySelectorAll<HTMLButtonElement>('[data-pane-preview="worker"]');
  expect(tiles).toHaveLength(2);
  await act(async () => tiles[0]!.click());
  expect(selections).toEqual([["local", "worker", false]]);
  expect(activate).toHaveBeenCalledWith("local", address, "tab-" + panel.id);
  await act(async () => tiles[1]!.click());
  expect(activate).toHaveBeenCalledWith("local", address, "tab-" + second.id);
  replacement = true;
  await act(async () => tiles[0]!.click());
  expect(activate).toHaveBeenCalledTimes(2);
});

it("follows the controlling agent when the window cannot show a dedicated browser pane", async () => {
  page = openPage();
  const shell = { tab_id: "a", pane_id: "shell", terminal_id: "ty" };
  spyOn(browserPanels, "list").mockReturnValue([{ ...panel, owners: [shell] }]);
  spyOn(host.http, "getJson").mockResolvedValue(read("worker", "terminal"));
  spyOn(host.browser, "controlState").mockResolvedValue(state);
  const activate = spyOn(docPanels, "activate").mockImplementation(() => {});
  const opened: string[] = [];
  function Workspace({ documents }: { documents: boolean }) {
    const onSelect = useActivitySelection(documents ? "lab" : null, shell, (_machine, pane) => opened.push(pane));
    return <ActivityPanel snapshot={snapshot} current="worker" workspace="lab" dock wide onClose={() => {}} onSelect={onSelect} />;
  }
  for (const documents of [false, true]) {
    await page.render(<SettingsProvider><Workspace documents={documents} /></SettingsProvider>);
    await act(async () => page.one<HTMLButtonElement>('[data-pane-preview="worker"]').click());
  }
  expect(opened).toEqual(["worker", "shell"]);
  expect(activate).not.toHaveBeenCalled();
});
