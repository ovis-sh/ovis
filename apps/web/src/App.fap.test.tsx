import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { App } from "./App.tsx";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { fapSocketPath } from "./lib/fap/link.ts";
import { canShowFapPane, useFapSurface } from "./lib/useFapSurface.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { holdIntervals, openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

const baseSnapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [
    { workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
    { workspace_id: "w2", label: "Beta", active_tab_id: "t2", number: 2, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null },
  ],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "Alpha tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w2", label: "Beta tab", number: 1, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p2", workspace_id: "w2", tab_id: "t2", terminal_id: "term2", revision: 1, focused: false, agent_status: "idle", cwd: "/work/beta", restore_error: "No test terminal" },
  ],
};

function waitForDom<T>(
  win: Page["window"],
  check: () => T | null | undefined,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const initial = check();
  if (initial !== null && initial !== undefined) return Promise.resolve(initial);
  return new Promise<T>((resolve, reject) => {
    const observer = new win.MutationObserver(() => {
      const found = check();
      if (found !== null && found !== undefined) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(found);
      }
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeoutMs);
    observer.observe(win.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    const after = check();
    if (after !== null && after !== undefined) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(after);
    }
  });
}

describe("SDK-only agent tasks", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:4884/");
    holdIntervals(page.window);
  });

  afterEach(async () => {
    await page.close();
  });

  async function mountApp(
    url: string,
    check: (requests: string[]) => Promise<void>,
    phone = false,
  ): Promise<void> {
    await page.close();
    page = openPage(url);
    holdIntervals(page.window);

    const undo: Array<() => void> = [];
    const install = (key: string, value: unknown): void => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      undo.push(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    };

    const requests: string[] = [];
    const agentSocketPath = fapSocketPath();
    class ObservedSocket extends DeviceNoticeWire {
      constructor(targetUrl: string) {
        super(targetUrl);
        if (targetUrl.includes(agentSocketPath)) requests.push(agentSocketPath);
      }
    }

    try {
      const { window } = page;
      const matchesQuery = (query: string) => phone
        ? query === "(max-width: 768px)" || query === "(pointer: coarse)"
        : query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)" || query === "(min-width: 980px)";
      const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
      Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
      window.happyDOM.setViewport({ width: phone ? 390 : 1440, height: phone ? 844 : 900 });
      Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
      Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
      install("localStorage", window.localStorage);
      install("sessionStorage", window.sessionStorage);
      install("location", window.location);
      install("history", window.history);
      Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
      install("matchMedia", matchMedia);
      install("HTMLElement", window.HTMLElement);
      install("HTMLInputElement", window.HTMLInputElement);
      install("HTMLTextAreaElement", window.HTMLTextAreaElement);
      install("Element", window.Element);
      install("Node", window.Node);
      install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
      install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
      install("MutationObserver", class { observe() {} disconnect() {} });
      install("ResizeObserver", class { observe() {} disconnect() {} });
      install("WebSocket", ObservedSocket);
      install("EventSource", class extends EventTarget { close() {} });
      install("__HERDR_TEST_HOOKS__", false);

      const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
      undo.push(() => terminal.mockRestore());
      const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
      undo.push(() => account.mockRestore());
      const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async (input: RequestInfo | URL) => {
            const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            const { pathname } = new URL(rawUrl, window.location.href);
            if (/^\/api\/(native-tasks|delegations|fap)(?:\/|$)/.test(pathname)) requests.push(pathname);
            if (pathname === "/api/health") {
              return Response.json({
                auth: { required: false, authenticated: true, role: "drive" },
                herdr: { version: "0.9.5", protocol: 22 },
                web_ui: { boot_id: "boot-fap-test", revision: "test" },
              });
            }
            if (pathname === "/api/machines") {
              return Response.json({
                machines: [
                  {
                    id: "local",
                    name: "Test PC",
                    kind: "local",
                    enabled: true,
                    state: "connected",
                    error: null,
                    snapshot: baseSnapshot,
                  },
                ],
              });
            }
            return new Response(null, { status: 404 });
          },
          { preconnect: globalThis.fetch.preconnect },
        ),
      );
      undo.push(() => fetch.mockRestore());

      window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      storeSelection("local", "p1");
      await page.render(<SettingsProvider><App /></SettingsProvider>);
      try {
        await check(requests);
      } finally {
        await page.render(null);
      }
    } finally {
      for (const step of undo.reverse()) step();
    }
  }

  it("refuses a worker hidden by zoom or missing from the layout without rejecting a visible worker", () => {
    const pane = { ...baseSnapshot.panes[0]!, restore_error: null };
    const rect = { x: 0, y: 0, width: 80, height: 24 };
    const layout = { workspace_id: "w1", tab_id: "t1", focused_pane_id: "other", zoomed: true,
      area: rect, panes: [{ pane_id: "p1", rect, focused: false }], splits: [] };
    const snapshot = { ...baseSnapshot, panes: [pane], layouts: [layout] };
    expect(canShowFapPane(snapshot, "p1", "new", "term1")).toBe(false);
    expect(canShowFapPane(snapshot, "p1", "new", undefined, "w1")).toBe(false);
    layout.zoomed = false;
    expect(canShowFapPane(snapshot, "p1", "new", "term1")).toBe(true);
    expect(canShowFapPane(snapshot, "p1", "new", undefined, "w1")).toBe(true);
    expect(canShowFapPane(snapshot, "p1", "new", undefined, "w2")).toBe(false);
    expect(canShowFapPane(snapshot, "p1", "old", "term1")).toBe(false);
    expect(canShowFapPane(snapshot, "p1", "new", "replaced")).toBe(false);
    layout.panes[0]!.pane_id = "other";
    expect(canShowFapPane(snapshot, "p1", "new", "term1")).toBe(false);
  });

  it("keeps an unbound deep link until landing and clears a bound thread when the last workspace closes", async () => {
    let tabs!: ReturnType<typeof useFapSurface>;
    function Probe({ scope }: { scope?: string }) {
      tabs = useFapSurface(scope, false);
      return null;
    }
    page.window.history.replaceState({}, "", "/?fap_thread=first&other=1");
    await page.render(<Probe />);
    expect(tabs.open).toBe(true);
    await page.render(<Probe scope="first-workspace" />);
    expect(tabs.tabs[0]?.id).toBe("first");
    await page.render(<Probe />);
    expect(tabs.open).toBe(false);
    expect(tabs.tabs).toEqual([]);
    expect(page.window.location.search).toBe("?other=1");
  });

  it("preserves titles and siblings on same-workspace history navigation and isolates a new workspace landing", async () => {
    let tabs!: ReturnType<typeof useFapSurface>;
    function Probe({ scope }: { scope: string }) {
      tabs = useFapSurface(scope, false);
      return null;
    }
    await page.render(<Probe scope="one" />);
    await act(async () => { tabs.toggle(); tabs.navigate("a", "agy", "First"); tabs.navigate("b", "claude", "Second"); });
    await act(async () => { tabs.pop("?pane=second&fap_thread=b"); });
    expect(tabs.tabs.map(tab => tab.title)).toEqual(["First", "Second"]);
    await act(async () => { tabs.pop("?pane=first&fap_thread=a"); });
    expect(tabs.link.threadId).toBe("a");
    expect(tabs.tabs.map(tab => tab.title)).toEqual(["First", "Second"]);
    await act(async () => { tabs.pop("?pane=third&fap_thread=c"); await page.render(<Probe scope="two" />); });
    expect(tabs.open).toBe(true);
    expect(tabs.tabs.map(tab => tab.id)).toEqual(["c"]);
  });

  function terminalOnly(requests: string[]) {
    const doc = page.window.document;
    expect(doc.querySelector('[data-testid="fap-toggle-btn"], [data-testid="fap-surface"], [data-testid="fap-tasks-tab"]')).toBeNull();
    expect(doc.querySelector(".chat-delegations, .chat-delegation, .fap-surface-host")).toBeNull();
    expect(doc.querySelector(".pane-column")?.className).not.toContain("file-panel-shown-w");
    const pane = doc.querySelector(".pane-split");
    expect(pane).not.toBeNull();
    expect(pane?.getAttribute("style") ?? "").not.toContain("display: none");
    expect(requests).toEqual([]);
  }

  for (const phone of [false, true]) {
    it("keeps the native pane on " + (phone ? "phone" : "desktop") + " even with an old task link", async () => {
      await mountApp("http://localhost:4884/?pane=p1&fap=tasks&fap_harness=agy&fap_cwd=%2Fwork&keep=yes", async requests => {
        await waitForDom(page.window, () => document.querySelector(".pane-split"), "native pane");
        terminalOnly(requests);
        const query = new URLSearchParams(page.window.location.search);
        expect(query.has("fap")).toBe(false);
        expect(query.has("fap_harness")).toBe(false);
        expect(query.has("fap_cwd")).toBe(false);
        expect(query.get("keep")).toBe("yes");
      }, phone);
    });
  }

  it("preserves pane selection and never opens the old agent surface on Back or Forward", async () => {
    await mountApp("http://localhost:4884/", async requests => {
      const tab = (name: string) => waitForDom(page.window, () => document.querySelector('[aria-label="Tabs of ' + name + '"]'), name);
      await tab("Alpha");
      terminalOnly(requests);
      for (const [search, name] of [["?pane=p2&fap=1", "Beta"], ["?pane=p1&fap_thread=old", "Alpha"]] as const) {
        await act(async () => {
          page.window.history.pushState({}, "", "/" + search);
          page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
        });
        await tab(name);
        terminalOnly(requests);
      }
    });
  });
});
