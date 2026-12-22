import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import { docPanels } from "./docPanels.ts";
import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { FILE_PREVIEW_KEY, WEB_PANEL_DOCKED_KEY, WEB_PANEL_KEY } from "./historyKeys.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { useFilePanels, type FilePanelsParams } from "./useFilePanels.ts";

const PANE = { pane_id: "p1", tab_id: "t1", terminal_id: "p1:term" };
const DIFF = { machineId: "local", paneId: "p1", directory: "/r", path: "src/app.ts", oldPath: null, scope: "workspace" as const, base: null, head: null, comparison: null };

let page: Page;
let panels: ReturnType<typeof useFilePanels>;
let entries: (object | null)[];
let index: number;

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  entries = [{ "ovis:nav": true }];
  index = 0;
  Object.defineProperties(page.window.history, Object.getOwnPropertyDescriptors({
    get state() { return entries[index]; },
    replaceState: (next: object | null) => { entries[index] = next; },
    pushState: (next: object | null) => { entries.splice(index + 1); entries.push(next); index += 1; },
    go: (steps: number) => {
      index += steps;
      const state = entries[index];
      page.window.dispatchEvent(new page.window.PopStateEvent("popstate", state === undefined ? {} : { state }));
    },
  }));
});

afterEach(async () => {
  docPanels.close("local", PANE);
  await page.close();
});

let params: Partial<FilePanelsParams>;
let chosen: Partial<Settings>;
const findPane: NonNullable<FilePanelsParams["findPane"]> = (machineId, paneId) => machineId === "local" && paneId === "p1" ? PANE : undefined;
function Probe() {
  panels = useFilePanels({ settings: { ...DEFAULT_SETTINGS, fileOpen: "split", ...chosen }, filePanelAvailable: true, selectedPaneId: "p1", selectedMachineId: "local", findPane, ...params });
  return null;
}

/** Drawn again with other parameters, it is the same hook going on: what a window that widens, or a setting that changes, does to it. */
async function mount(over: Partial<FilePanelsParams> = {}, settings: Partial<Settings> = {}): Promise<void> {
  params = over;
  chosen = settings;
  await page.render(createElement(Probe));
}

const tabs = (): string[] => (docPanels.of("local", PANE)?.tabs ?? []).map((tab) => `${tab.doc.kind} ${tab.doc.kind === "web" ? tab.doc.url : tab.doc.path}`);
const fileEntries = (): number => entries.filter((entry) => (entry as Record<string, unknown> | null)?.[FILE_PREVIEW_KEY] !== undefined).length;
const pageEntries = (): number => entries.filter((entry) => { const state = entry as Record<string, unknown> | null; return state?.[WEB_PANEL_KEY] !== undefined || state?.[WEB_PANEL_DOCKED_KEY] !== undefined; }).length;
const frontTab = (): string | undefined => {
  const panel = docPanels.of("local", PANE);
  const tab = panel?.tabs.find((candidate) => candidate.id === panel.active);
  return tab === undefined ? undefined : tab.doc.kind === "web" ? tab.doc.url : tab.doc.path;
};
/** the panel of the server's each page beside the pane is known as */
const knownAs = (): (string | undefined)[] => (docPanels.of("local", PANE)?.tabs ?? []).flatMap((tab) => tab.doc.kind === "web" ? [tab.doc.panelId] : []);
const PAGES = { webLinks: "panel" as const };
const kept = (over: Partial<BrowserPanel> = {}): BrowserPanel => ({
  id: "bp_page", machine_id: "local", url: "http://localhost:5173/app", runs_in: "viewer", profile: "viewer", opened_at: 1,
  owners: [{ tab_id: "t1", pane_id: "p1", terminal_id: "p1:term" }], ...over,
});

it("gives every file, from the pane or from Files, and every change a tab of its own beside the pane", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file docs/guide.md"]);
  expect(panels.viewing).toBeNull();
  expect(fileEntries()).toBe(0);

  await act(async () => { panels.openPaneFile({ path: "src/app.ts:7", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.viewFile("notes.txt"); });
  await act(async () => { panels.openDiff(DIFF); });
  expect(tabs()).toEqual(["file docs/guide.md", "file src/app.ts:7", "file notes.txt", "diff src/app.ts"]);
  expect(panels.viewing).toBeNull();
  expect(panels.diffViewing).toBeNull();
});

it.each([
  ["a name that does not say it is a file", {}, {}, "src/tools"],
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}, "docs/guide.md"],
  ["a pane no roster holds", { findPane: () => undefined }, {}, "docs/guide.md"],
  ["a caller that names no roster", { findPane: undefined }, {}, "docs/guide.md"],
  ["a tab herdr shows one pane of", { paneZoomed: () => true }, {}, "docs/guide.md"],
  ["Open files > In a popup", {}, { fileOpen: "popup" as const }, "docs/guide.md"],
  ["Open files > Beside the pane", {}, { fileOpen: "panel" as const }, "docs/guide.md"],
])("opens %s in the viewer as before", async (_what, over, settings, path) => {
  await mount(over, settings);
  await act(async () => { panels.openPaneFile({ path, paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path, paneId: "p1" });
  expect(fileEntries()).toBe(1);
});

it("puts a file of any kind beside the pane, from the pane or from Files, when its name says what it is", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "shots/a.png", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.viewFile("/r/paper.PDF"); });
  await act(async () => { panels.openPaneFile({ path: "demo.mp4", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openPaneFile({ path: "Makefile:12", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openPaneFile({ path: "dist/app.zip", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file shots/a.png", "file /r/paper.PDF", "file demo.mp4", "file Makefile:12", "file dist/app.zip"]);
  expect(panels.viewing).toBeNull();
  expect(fileEntries()).toBe(0);
});

it("leaves the panel beside the pane column to text alone", async () => {
  await mount({}, { fileOpen: "panel" });
  await act(async () => { panels.openPaneFile({ path: "VERSION", paneId: "p1", machineId: "local" }); });
  expect(panels.fileDocked).toBe(false);
  await act(async () => { panels.reportFileKind("file", "VERSION"); });
  expect(panels.fileDocked).toBe(false);
  await act(async () => { panels.reportFileKind("text", "VERSION"); });
  expect(panels.fileDocked).toBe(true);
  expect(tabs()).toEqual([]);
});

it("keeps a change in its dialog where the split cannot take it", async () => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openDiff(DIFF); });
  expect(tabs()).toEqual([]);
  expect(panels.diffViewing).toEqual(DIFF);
});

it.each(["text", "file"] as const)("moves a popup into the split once a file (%s) was found there, and gives its entry back", async (kind) => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "VERSION", paneId: "p1", machineId: "local" }); });
  expect(panels.viewing).toMatchObject({ path: "VERSION" });
  await act(async () => { panels.reportFileKind(kind, "VERSION"); });
  expect(tabs()).toEqual(["file VERSION"]);
  expect(panels.viewing).toBeNull();
  expect(index).toBe(0);
});

it("moves the file chosen among several of the same name, not the name", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "VERSION:3", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("text", "/r/lib/VERSION:3"); });
  expect(tabs()).toEqual(["file /r/lib/VERSION:3"]);
});

it("opens a file the PC listed as one beside the pane at once, whatever its name says", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "/r/VERSION", paneId: "p1", machineId: "local", presentation: "split" }); });
  expect(tabs()).toEqual(["file /r/VERSION"]);
  expect(panels.viewing).toBeNull();
  await mount({}, { fileOpen: "popup" });
  await act(async () => { panels.openPaneFile({ path: "/r/VERSION", paneId: "p1", machineId: "local", presentation: "split" }); });
  expect(panels.viewing).toEqual({ path: "/r/VERSION", paneId: "p1", machineId: "local" });
});

it("offers lists beside the pane only where files open beside it, and opens Files on the tab asked for", async () => {
  await mount();
  expect(panels.listsOn).toBe(true);
  await act(async () => { panels.revealFiles("changes"); });
  expect([panels.filesOpen, panels.filesTab]).toEqual([true, "changes"]);
  const asked = panels.filesAsked;
  await act(async () => { panels.revealFiles("changes"); });
  expect(panels.filesAsked).toBe(asked + 1);
  await act(async () => { panels.revealFiles(); });
  expect(panels.filesTab).toBe("browse");
  for (const [over, settings] of [[{ filePanelAvailable: false }, {}], [{}, { fileOpen: "popup" as const }], [{}, { fileOpen: "panel" as const }]] as const) {
    await mount(over, settings);
    expect(panels.listsOn).toBe(false);
  }
});

it("leaves a folder in its popup, and offers no header button for it", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "src/tools", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("folder", "src/tools"); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path: "src/tools" });
  expect(panels.toggleFilePresentation).toBeUndefined();
});

it("gives a file from Files that says it is one only once read a tab of its own, and closes a Files dialog that stood over the app", async () => {
  await mount({}, { filesPanel: false });
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.viewFile("VERSION"); });
  expect(panels.viewing).toMatchObject({ path: "VERSION" });
  expect(panels.filesOpen).toBe(true);
  await act(async () => { panels.reportFileKind("text", "VERSION"); });
  expect(tabs()).toEqual(["file docs/guide.md", "file VERSION"]);
  expect(panels.viewing).toBeNull();
  expect(panels.filesOpen).toBe(false);
});

it("leaves Files open where it stands beside the panes", async () => {
  await mount({}, { filesPanel: true });
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.viewFile("VERSION"); });
  await act(async () => { panels.reportFileKind("text", "VERSION"); });
  expect(tabs()).toEqual(["file VERSION"]);
  expect(panels.filesOpen).toBe(true);
});

it.each([["docs/guide.md", "text"], ["shots/a.png", "file"]] as const)("offers the popup's header button for a file found (%s), and moves that file into the split", async (path, kind) => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openPaneFile({ path, paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind(kind, path); });
  expect(panels.viewing).toMatchObject({ path });
  expect(panels.toggleFilePresentation).toBeUndefined();

  await mount();
  expect(panels.viewing).toMatchObject({ path });
  await act(async () => { panels.toggleFilePresentation!(); });
  expect(tabs()).toEqual([`file ${path}`]);
  expect(panels.viewing).toBeNull();
});

it("shows a folder its tab found under a file's name as a popup, and does not send it back", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "notes.md", paneId: "p1", machineId: "local", presentation: "popup" }); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path: "notes.md", presentation: "popup" });
  await act(async () => { panels.reportFileKind("folder", "notes.md"); });
  expect(tabs()).toEqual([]);
  expect(panels.toggleFilePresentation).toBeUndefined();
});

it("puts a page opened beside the pane in that pane's own tab, as a tab of its own, with no page in the window's place and no history entry", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { expect(panels.openWebPage("http://127.0.0.1:5173/app", false, "local")).toBe(true); });
  await act(async () => { panels.openPaneFile({ path: "src/app.ts", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app", "file src/app.ts"]);
  expect(panels.webPage).toBeNull();
  expect(pageEntries()).toBe(0);

  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app", "file src/app.ts"]);
  expect(frontTab()).toBe("http://localhost:5173/app");
});

it("opens a page the other way on Shift, into the split too", async () => {
  await mount({}, { webLinks: "tab" });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/", false, "local")).toBe(false); });
  expect(tabs()).toEqual([]);
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/", true, "local")).toBe(true); });
  expect(tabs()).toEqual(["web http://localhost:5173/"]);

  await mount({}, PAGES);
  await act(async () => { expect(panels.openWebPage("http://localhost:3000/", true, "local")).toBe(false); });
  expect(tabs()).toEqual(["web http://localhost:5173/"]);
  expect(panels.webPage).toBeNull();
});

it.each([
  ["Open files > In a popup", {}, { fileOpen: "popup" as const }],
  ["Open files > Beside the pane", {}, { fileOpen: "panel" as const }],
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}],
  ["a pane no roster holds", { findPane: () => undefined }, {}],
  ["no pane in front", { selectedPaneId: null }, {}],
  ["a pane of another PC in front", { selectedMachineId: "desk" }, {}],
])("shows a page in the window's own place as before with %s", async (_what, over, settings) => {
  await mount(over, { ...PAGES, ...settings });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  expect(tabs()).toEqual([]);
  expect(panels.webPage).toBe("http://localhost:5173/app");
});

it("opens no page of an address this window cannot frame, in the split as elsewhere", async () => {
  await mount({}, PAGES);
  await act(async () => {
    expect(panels.openWebPage("https://example.com/", false, "local")).toBe(false);
    expect(panels.openWebPage("http://localhost:7317/", false, "local")).toBe(false);
  });
  expect(tabs()).toEqual([]);
  expect(panels.webPage).toBeNull();
});

it("places the panel the server keeps for a tab beside the pane it names, once: asked again, it leaves what is in front there in front", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { expect(panels.placeBrowserPanel(kept(), "t1")).toBe(true); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app"]);
  await act(async () => { panels.openPaneFile({ path: "src/app.ts", paneId: "p1", machineId: "local" }); });
  await act(async () => { expect(panels.placeBrowserPanel(kept(), "t1")).toBe(true); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app", "file src/app.ts"]);
  expect(frontTab()).toBe("src/app.ts");
  expect(panels.webPage).toBeNull();
});

it("places a panel under the address this browser keeps its page by, whichever name of the PC the server was given", async () => {
  await mount({}, PAGES);
  await act(async () => { expect(panels.placeBrowserPanel(kept({ url: "http://127.0.0.1:5173/app" }), "t1")).toBe(true); });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  expect(tabs()).toEqual(["web http://localhost:5173/app"]);
});

it.each([
  ["a tab the panel is not held by", {}, {}, kept(), "t2"],
  ["an owner no roster holds", {}, {}, kept({ owners: [{ tab_id: "t1", pane_id: "p7" }] }), "t1"],
  ["an owner the roster shows in another tab", { findPane: () => ({ ...PANE, tab_id: "t5" }) }, {}, kept(), "t1"],
  ["an address this window cannot frame", {}, {}, kept({ url: "http://localhost:7317/" }), "t1"],
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}, kept(), "t1"],
  ["Open files not In a split", {}, { fileOpen: "panel" as const }, kept(), "t1"],
])("places no panel for %s, and says so", async (_what, over, settings, panel, tabId) => {
  await mount(over, { ...PAGES, ...settings });
  await act(async () => { expect(panels.placeBrowserPanel(panel, tabId)).toBe(false); });
  expect(tabs()).toEqual([]);
});

it("says a panel stands in the layout where it does already, though Open files is no longer In a split", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openWebPage("http://localhost:5173/app", false, "local"); });
  await mount({}, { ...PAGES, fileOpen: "panel" });
  await act(async () => { expect(panels.placeBrowserPanel(kept(), "t1")).toBe(true); });
  expect(tabs()).toEqual(["web http://localhost:5173/app"]);
});

it("knows a placed page as the panel the server keeps: one that stood there with none takes it, and one known as a panel stays that panel", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openWebPage("http://localhost:5173/app", false, "local"); });
  expect(knownAs()).toEqual([undefined]);
  await act(async () => { expect(panels.placeBrowserPanel(kept(), "t1")).toBe(true); });
  expect(knownAs()).toEqual(["bp_page"]);
  await act(async () => { expect(panels.placeBrowserPanel(kept({ id: "bp_other" }), "t1")).toBe(true); });
  expect(knownAs()).toEqual(["bp_page"]);
});

it("shows a page whose address the layout would not read back in the window's own place: in the split a reload would lose it", async () => {
  await mount({}, PAGES);
  const long = `http://localhost:5173/?q=${"a".repeat(2048)}`;
  await act(async () => { expect(panels.openWebPage(long, false, "local")).toBe(true); });
  expect(tabs()).toEqual([]);
  expect(panels.webPage).toBe(long);
});
