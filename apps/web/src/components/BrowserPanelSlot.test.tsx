import { afterEach, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { ControlState } from "../../../../packages/protocol/browser-control.ts";
import type { BrowserPanel, OpenBrowserPanelRequest } from "../../../../packages/protocol/browser-panel.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BrowserPanelStore } from "../lib/browserPanels.ts";
import { host } from "../lib/host.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserPanelSlot, type BrowserPanelSlotProps } from "./BrowserPanelSlot.tsx";

const LISTED = "https://docs.example.test/doc/plan";

/** a site the server keeps for the tab `t1`, drawn by the window (`viewer`: its PC lists the origin) or the agent's browser (`pc`) */
const site = (url: string, runs_in: BrowserPanel["runs_in"]): BrowserPanel =>
  ({ id: "bp_site", machine_id: "local", url, runs_in, profile: runs_in === "viewer" ? "viewer" : "agent", owners: [{ tab_id: "t1", pane_id: "t1:p1", placement: "pane" }], opened_at: 1 });

const driven = (url: string): ControlState => ({
  seq: 1, frame: { data: "data:image/jpeg;base64,AA", width: 1280, height: 800 },
  control: { panel_id: "bp_site", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "t1", pane_id: "t1:p1" }, target_id: "x", holder: "agent", url, title: "", last_action: null, started_at: 1 },
});

let page: Page | undefined;
let control: { mockRestore(): void } | undefined;
afterEach(async () => { await page?.close(); page = undefined; control?.mockRestore(); control = undefined; });

/**
 * The slot of a site the server already keeps as `kept`, as the window `origin` shows it beside the pane `t1:p1`.
 * `control`: what the server answers a read of the panel's control with, once; nobody drives the page where left out.
 */
async function slot(kept: BrowserPanel, { origin = "http://127.0.0.1:7317/", shell = false, state }: { origin?: string; shell?: boolean; state?: ControlState } = {}) {
  page = openPage(origin);
  // the page's card (a popover) watches its own element as it opens
  page.setGlobals({ MutationObserver: page.window.MutationObserver });
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
  if (shell) page.window.document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const reads: PromiseWithResolvers<ControlState>[] = [];
  control = spyOn(host.browser, "controlState").mockImplementation(() => {
    const answer = Promise.withResolvers<ControlState>();
    reads.push(answer);
    return answer.promise;
  });
  const panels = new BrowserPanelStore({
    list: async () => [structuredClone(kept)],
    open: async ({ url }: OpenBrowserPanelRequest) => { if (url !== kept.url) throw new Error(`not asked: ${url}`); return structuredClone(kept); },
    close: async () => null,
  }, () => { throw new Error("no paired PC here"); });
  const props: BrowserPanelSlotProps = {
    page: `site:${kept.url}`, watching: false, live: true, machineId: "local", pane: { pane_id: "t1:p1", tab_id: "t1" }, close: () => {}, panels,
    machines: [{ id: "local", name: "Desk", kind: "local", enabled: true, state: "connected", error: null, snapshot: { panes: [{ pane_id: "t1:p1", tab_id: "t1" }], tabs: [], workspaces: [] } as unknown as SessionSnapshot }],
  };
  await page.render(<SettingsProvider><BrowserPanelSlot {...props} /></SettingsProvider>);
  // the server answers its list and the open, and the slot then reads the panel's control
  for (let turn = 0; turn < 20 && reads.length === 0; turn++) await act(async () => { await Promise.resolve(); });
  if (state !== undefined) await act(async () => { reads[0]!.resolve(state); });
  return {
    frame: () => page!.container.querySelector<HTMLIFrameElement>("iframe.web-panel-page"),
    notice: () => page!.container.querySelector<HTMLElement>(".web-panel-notice[data-site]"),
    /** what the page's card says of where it is shown */
    async shownIn(): Promise<string> {
      await act(async () => { page!.one<HTMLButtonElement>('[aria-label="About this page"]').click(); });
      return [...page!.window.document.querySelectorAll(".browser-panel-facts dd")].map((row) => row.textContent ?? "").join("\n");
    },
  };
}

it("frames a site the server says a window draws, at the site's own address, and says it is shown in this browser's own profile", async () => {
  const shown = await slot(site(LISTED, "viewer"));
  expect(shown.frame()?.getAttribute("src")).toBe(LISTED);
  expect(shown.notice()).toBeNull();
  expect(page!.one('[aria-label="Open in a new tab"]').getAttribute("href")).toBe(LISTED);
  const told = await shown.shownIn();
  expect(told).toContain("This window");
  expect(told).not.toContain("agent");
});

it("frames no site the server says the agent's browser draws: the notice stands in its place, as before", async () => {
  const shown = await slot(site("https://example.com/", "pc"));
  expect(shown.frame()).toBeNull();
  expect(shown.notice()?.querySelector("a")?.getAttribute("href")).toBe("https://example.com/");
  expect(await shown.shownIn()).toContain("agent's browser on Desk");
});

it("frames no site where this window's page policy cannot: in the hosted shell, and an http site from an https app", async () => {
  const hosted = await slot(site(LISTED, "viewer"), { origin: "https://app.example.test/s/abc/", shell: true });
  expect(hosted.frame()).toBeNull();
  expect(hosted.notice()).not.toBeNull();
  await page!.close();
  const mixed = await slot(site("http://wiki.example.test:8080/", "viewer"), { origin: "https://pc.example.test/" });
  expect(mixed.frame()).toBeNull();
  expect(mixed.notice()).not.toBeNull();
  await page!.close();
  // the same http site from an http app is framed
  const plain = await slot(site("http://wiki.example.test:8080/", "viewer"), { origin: "http://pc.example.test:7317/" });
  expect(plain.frame()?.getAttribute("src")).toBe("http://wiki.example.test:8080/");
});

it("gives the frame's place to the agent's browser while an agent drives a site this window frames", async () => {
  const shown = await slot(site(LISTED, "viewer"), { state: driven(LISTED) });
  expect(shown.frame()).toBeNull();
  expect(shown.notice()).toBeNull();
  expect(page!.container.querySelector("[data-remote-keys]")).not.toBeNull();
  expect(await shown.shownIn()).toContain("agent's browser on Desk");
});
