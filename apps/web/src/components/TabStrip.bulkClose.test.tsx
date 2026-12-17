import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { clearOptimisticRoster, optimisticRoster } from "../lib/optimisticRoster.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { setSidebarPins } from "../lib/sidebarPins.ts";
import type { RenameRequest } from "../lib/useRenameRequest.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";
import { TabStrip, type TabStripProps } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const workspace: WorkspaceInfo = { workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null };
const pane = (tabId: string, working = false, terminal = `${tabId}:term`): PaneInfo =>
  ({ pane_id: `${tabId}:p`, workspace_id: "w1", tab_id: tabId, terminal_id: terminal, revision: 1, focused: false, agent_status: working ? "working" : "idle", ...(working ? { agent: "claude" } : {}) });
const roster = (tabs: string[], working: string[] = [], terminals: Record<string, string> = {}): SessionSnapshot => ({
  protocol: 22, version: "test", workspaces: [{ ...workspace, tab_count: tabs.length, pane_count: tabs.length }], layouts: [], agents: [],
  tabs: tabs.map((tabId, index) => ({ tab_id: tabId, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: false, agent_status: working.includes(tabId) ? "working" : "idle" })),
  panes: tabs.map((tabId) => pane(tabId, working.includes(tabId), terminals[tabId])),
});

describe("closing several tabs from one tab's menu", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let fetch: Mock<typeof globalThis.fetch>;
  let closed: string[];
  let otherRequests: string[];
  // herdr's answers to closes, kept back until the test gives them; null answers each close at once
  let heldAnswers: Array<() => void> | null;
  let picked: string[];

  beforeEach(() => {
    clearOptimisticRoster();
    page = openPage();
    closed = [];
    otherRequests = [];
    heldAnswers = null;
    picked = [];
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
      innerWidth: { configurable: true, value: 1280 },
      innerHeight: { configurable: true, value: 800 },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/tab/close")) {
        closed.push((JSON.parse(typeof init?.body === "string" ? init.body : "null") as { tab_id: string }).tab_id);
        const held = heldAnswers;
        if (held !== null) await new Promise<void>((answer) => held.push(answer));
      } else otherRequests.push(url);
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    // the strip goes first: a store emptied under a drawn strip would draw it once more, after the test looked
    await page.render(null);
    setSidebarPins([]);
    clearOptimisticRoster();
    fetch.mockRestore();
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const draw = (shown: SessionSnapshot, open: string, props: Partial<TabStripProps> = {}) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
    createElement(TabStrip, { snapshot: shown, workspace: shown.workspaces[0]!, selectedPane: shown.panes.find((entry) => entry.tab_id === open)!, onSelectPane: (paneId: string) => { picked.push(paneId); }, onNewTab: () => {}, onNewTerminal: async () => {}, ...props }))));
  const menuIds = () => [...page.window.document.querySelectorAll(".row-menu button[data-item], .row-sheet button[data-item]")].map((item) => item.getAttribute("data-item"));
  const menuOf = async (tabId: string) => {
    await act(async () => {
      page.one(`[data-tab-id="${tabId}"]`).dispatchEvent(new page.window.PointerEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    return menuIds();
  };
  const TURNS = 200;
  const until = (arrived: () => boolean, what: string): Promise<void> => new Promise((resolve, reject) => {
    let turns = 0;
    const turn = (): void => {
      if (arrived()) resolve();
      else if (++turns > TURNS) reject(new Error(`Timed out waiting until ${what}`));
      else setImmediate(turn);
    };
    turn();
  });
  // a close is drawn at once and committed at herdr's answer, each a step of the optimistic roster's version:
  // `run` and the answers to the closes it starts are one act, so nothing is drawn after the test looked
  const withCloses = (closes: number, run: () => void | Promise<void>) => act(async () => {
    const before = optimisticRoster.version();
    await run();
    await until(() => optimisticRoster.version() >= before + 2 * closes, `herdr's answers to ${closes} closes are taken`);
  });
  const answerHeld = () => act(async () => {
    const answers = heldAnswers!.splice(0);
    const before = optimisticRoster.version();
    for (const answer of answers) answer();
    await until(() => optimisticRoster.version() >= before + answers.length, `herdr's ${answers.length} held answers are taken`);
  });
  const pressMenu = (id: string, closes = 0) => withCloses(closes, () => {
    const item = page.window.document.querySelector(`.row-menu button[data-item="${id}"], .row-sheet button[data-item="${id}"]`);
    if (!item) throw new Error(`Missing menu item ${id}`);
    (item as unknown as HTMLButtonElement).click();
  });
  const dialogs = () => [...page.window.document.querySelectorAll('[role="alertdialog"]')];
  const answer = (yes: boolean, closes = 0) => withCloses(closes, () => {
    const [cancel, confirm] = [...dialogs()[0]!.querySelectorAll("button")] as unknown as HTMLButtonElement[];
    (yes ? confirm : cancel)!.click();
  });
  const drawnTabs = () => [...page.container.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.dataset["tabId"]);
  const lock = (paneId: string): void => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentLocks: true, lockedAgents: [`local:${paneId}`] }));
    setSidebarPins([`local:${paneId}`]);
  };

  it("offers each bulk close only where it has a tab to close", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    const first = await menuOf("t1");
    expect(first).toContain("close-others");
    expect(first).toContain("close-right");
    const last = await menuOf("t3");
    expect(last).toContain("close-others");
    expect(last).not.toContain("close-right");
    await page.render(null);
    await draw(roster(["t1"]), "t1");
    const alone = await menuOf("t1");
    expect(alone).not.toContain("close-others");
    expect(alone).not.toContain("close-right");
    expect(alone).toContain("close-tab");
  });

  it("closes every other tab through the tab close route and keeps the menu's own tab", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t2");
    await pressMenu("close-others", 2);
    expect(closed).toEqual(["t1", "t3"]);
    expect(otherRequests).toEqual([]);
    expect(drawnTabs()).toEqual(["t2"]);
    expect(dialogs()).toHaveLength(0);
  });

  it("opens the tab that stays when the open tab is one of the closed", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t2");
    await pressMenu("close-others", 2);
    expect([...new Set(picked)]).toEqual(["t2:p"]);
  });

  it("closes the tabs drawn after the menu's tab and none before it", async () => {
    await draw(roster(["t1", "t2", "t3", "t4"]), "t1");
    await menuOf("t2");
    await pressMenu("close-right", 2);
    expect(closed).toEqual(["t3", "t4"]);
    expect(drawnTabs()).toEqual(["t1", "t2"]);
    expect(picked).toEqual([]);
  });

  it("never closes a tab holding a locked agent, and offers nothing when only such tabs are left", async () => {
    lock("t2:p");
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others", 1);
    expect(closed).toEqual(["t3"]);
    expect(drawnTabs()).toEqual(["t1", "t2"]);
    await page.render(null);
    clearOptimisticRoster();
    await draw(roster(["t1", "t2"]), "t1");
    const items = await menuOf("t1");
    expect(items).not.toContain("close-others");
    expect(items).not.toContain("close-right");
  });

  it("asks once before closing tabs with an agent at work, and closes them all on a yes", async () => {
    await draw(roster(["t1", "t2", "t3", "t4"], ["t2", "t4"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(1);
    const closing = 3, withAgentAtWork = 2;
    expect(dialogs()[0]!.querySelector("h2")?.textContent).toContain(String(closing));
    expect(dialogs()[0]!.querySelector("p")?.textContent).toContain(String(withAgentAtWork));
    await answer(true, 3);
    expect(closed).toEqual(["t2", "t3", "t4"]);
    expect(dialogs()).toHaveLength(0);
    expect(drawnTabs()).toEqual(["t1"]);
  });

  it("closes nothing on a no", async () => {
    await draw(roster(["t1", "t2", "t3"], ["t3"]), "t1");
    await menuOf("t1");
    await pressMenu("close-right");
    expect(dialogs()).toHaveLength(1);
    await answer(false);
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(0);
    expect(drawnTabs()).toEqual(["t1", "t2", "t3"]);
  });

  it("drops the question, and closes nothing, once the tabs that would close are not the ones it named", async () => {
    await draw(roster(["t1", "t2", "t3"], ["t3"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(dialogs()).toHaveLength(1);
    // a tab opened from another device while the question is open
    await draw(roster(["t1", "t2", "t3", "t4"], ["t3"]), "t1");
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual([]);
    expect(drawnTabs()).toEqual(["t1", "t2", "t3", "t4"]);
  });

  it("drops the question once another tab took the id of a tab it named", async () => {
    await draw(roster(["t1", "t2", "t3"], ["t3"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(dialogs()).toHaveLength(1);
    // t3 was closed elsewhere and herdr gave its id to a new tab, at work too: the row reads the same, and is not
    await draw(roster(["t1", "t2", "t3"], ["t3"], { t3: "another terminal" }), "t1");
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual([]);
  });

  it("asks nothing when the only agent at work is in the tab that stays", async () => {
    await draw(roster(["t1", "t2", "t3"], ["t1"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others", 2);
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual(["t2", "t3"]);
  });

  it("asks the one tab's own question when a bulk close takes a single tab at work", async () => {
    await draw(roster(["t1", "t2"], ["t2"]), "t1");
    await menuOf("t2");
    await pressMenu("close-tab");
    const ownQuestion = dialogs()[0]?.textContent;
    await answer(false);
    await menuOf("t1");
    await pressMenu("close-others");
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0]?.textContent).toBe(ownQuestion);
    await answer(true, 1);
    expect(closed).toEqual(["t2"]);
  });

  it("keeps that one-tab question a bulk close's: it goes, and closes nothing, once the bulk close would close other tabs", async () => {
    await draw(roster(["t1", "t2"], ["t2"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(dialogs()).toHaveLength(1);
    await draw(roster(["t1", "t2", "t3"], ["t2"]), "t1");
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual([]);
    expect(drawnTabs()).toEqual(["t1", "t2", "t3"]);
  });

  it("takes the palette's request for the open tab, and tells it was handled", async () => {
    let handled = 0;
    const shown = roster(["t1", "t2", "t3", "t4"]);
    await draw(shown, "t2", { closeRequest: null, onCloseHandled: () => { handled += 1; } });
    heldAnswers = [];
    await draw(shown, "t2", { closeRequest: { machineId: "local", paneId: "t2:p", scope: "right" }, onCloseHandled: () => { handled += 1; } });
    expect(closed).toEqual(["t3", "t4"]);
    expect(handled).toBe(1);
    await answerHeld();
    await draw(shown, "t2", { closeRequest: { machineId: "local", paneId: "t2:p", scope: "others" }, onCloseHandled: () => { handled += 1; } });
    expect(closed).toEqual(["t3", "t4", "t1"]);
    expect(handled).toBe(2);
    await answerHeld();
  });

  it("gives a watching device no bulk close, by menu or by request", async () => {
    const shown = roster(["t1", "t2", "t3"]);
    await draw(shown, "t1", { closable: false });
    const items = await menuOf("t1");
    expect(items).not.toContain("close-others");
    expect(items).not.toContain("close-right");
    await draw(shown, "t1", { closable: false, closeRequest: { machineId: "local", paneId: "t1:p", scope: "others" }, onCloseHandled: () => {} });
    expect(closed).toEqual([]);
  });

  it("asks a lone tab that draws no row nothing for a bulk close, though its own Close still asks", async () => {
    const lone = roster(["t1"]);
    page.window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof page.window.matchMedia;
    const drawCanvas = (request: RenameRequest | null) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: lone, pane: lone.panes[0]!, selectedPaneId: "t1:p", onSelect: () => {}, onChanged: () => {}, closeTabRequest: request, renderPane: () => createElement("div") }))));
    await drawCanvas(null);
    await drawCanvas({ machineId: "local", paneId: "t1:p", scope: "others" });
    expect(dialogs()).toHaveLength(0);
    await drawCanvas({ machineId: "local", paneId: "t1:p" });
    expect(dialogs()).toHaveLength(1);
    expect(closed).toEqual([]);
  });
});
