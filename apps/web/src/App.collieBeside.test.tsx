import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import { act, Fragment } from "react";
import type { HerdrPane, SessionSnapshot, TabInfo, WorkspaceInfo } from "../../../packages/protocol/protocol.ts";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { App } from "./App.tsx";
import type { ChatTimelineProps, ChatTimelineRow } from "./components/ChatTimeline.tsx";
import * as timelineLoader from "./components/chatTimelineLoader.ts";
import { installAppGlobals } from "./lib/appWindow.fixture.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { actUntil, openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSplit } from "./lib/split.ts";
import { storeSelection } from "./lib/useSplitView.ts";

// each case starts the whole App, which a busy machine takes seconds for
setDefaultTimeout(30_000);

// The whole App on a project with a Collie (`c1`, in the main checkout) and two worktrees, whose Chat names both.
const WORKTREES = { w2: "fix-cart", w3: "fix-tax" };
const REPLY = "Working on `fix-cart` and fix-tax. Not a name: [fix-tax](https://example.com/fix-tax).\n\n```\nfix-cart\n```";
const PLACES: Record<string, string[]> = { w1: ["m1", "c1"], w2: ["o1"], w3: ["z1"] };

function roster(places = PLACES, collies = ["c1"]): SessionSnapshot {
  const panes = Object.entries(places).flatMap(([workspace_id, ids]) => ids.map((id) => ({
    pane_id: id, tab_id: `${id}:t`, workspace_id, terminal_id: `${id}:term`, revision: 1, focused: id === "m1", agent: "claude", agent_status: "idle", cwd: `/${workspace_id}`,
  }) as HerdrPane));
  return {
    ...NOTICE_SNAPSHOT, collies, panes,
    workspaces: Object.keys(places).map((id, at) => ({ workspace_id: id, label: WORKTREES[id as "w2"] ?? "shop", active_tab_id: `${places[id]![0]}:t`, number: at + 1, tab_count: places[id]!.length, pane_count: places[id]!.length, focused: at === 0, agent_status: "idle",
      worktree: { is_linked_worktree: id !== "w1", repo_key: "shop", repo_name: "shop", checkout_path: `/${id}` } }) as WorkspaceInfo),
    tabs: panes.map((pane, at) => ({ tab_id: pane.tab_id, workspace_id: pane.workspace_id, label: `Tab of ${pane.pane_id}`, number: at + 1, pane_count: 1, focused: false, agent_status: "idle" }) as TabInfo),
  };
}
const machines = (snapshot: SessionSnapshot) => [{ id: "local", name: "Test PC", kind: "local" as const, enabled: true, state: "connected" as const, error: null, snapshot }];

/** Every row of a Chat: happy-dom has no heights, and the list Chat uses draws none without them. */
const AllRows = <Row extends ChatTimelineRow>({ rows, renderRow }: ChatTimelineProps<Row>) => <>{rows.map((row, at) => <Fragment key={row.key}>{renderRow(row, at)}</Fragment>)}</>;

let page: Page;
let wide: boolean;
beforeEach(() => {
  page = openPage("http://localhost:4882/"); wide = true;
  // happy-dom cannot read the CSS.escape() in Chat's selector for a row
  Object.defineProperty(page.window.HTMLElement.prototype, "querySelector", { configurable: true, value(this: never, selector: string) {
    return selector.startsWith("[data-chat-row=") ? null : page.window.Element.prototype.querySelector.call(this, selector);
  } });
  // without a width of its own a tab strip draws one tab
  Object.defineProperty(page.window.HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.classList.contains("tab-strip") ? 4096 : 0; } });
});
afterEach(async () => { await page.close(); });

interface Shown { push: (snapshot: SessionSnapshot) => Promise<void>; writes: string[] }

async function app(check: (shown: Shown) => Promise<void>, { collie = true, start = "c1", view = "terminal" }: { collie?: boolean; start?: string; view?: "chat" | "terminal" } = {}): Promise<void> {
  const { window } = page;
  const matchesQuery = (query: string): boolean => wide ? query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)" : query.includes("max-width");
  const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
  window.happyDOM.setViewport({ width: wide ? 1440 : 390, height: 900 });
  const sockets: DeviceNoticeWire[] = [];
  installAppGlobals(page, class extends DeviceNoticeWire {
    constructor(url: string) { super(url); sockets.push(this); }
  });
  page.setGlobals({
    matchMedia, HTMLInputElement: window.HTMLInputElement, HTMLTextAreaElement: window.HTMLTextAreaElement, HTMLDivElement: window.HTMLDivElement, KeyboardEvent: window.KeyboardEvent, PointerEvent: window.PointerEvent, CSS: window.CSS,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  });
  const writes: string[] = [];
  let now = roster();
  using _terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
  using _timeline = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(AllRows);
  using _account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
  using _fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if ((init?.method ?? "GET") !== "GET") writes.push(url.pathname);
    if (url.pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
    if (url.pathname === "/api/machines") return Response.json({ machines: machines(now) });
    if (url.pathname === "/api/session") return Response.json({ snapshot: now });
    if (url.pathname.endsWith("pane/conversation")) return Response.json({ source: "claude-transcript", activity: "idle", turns: [
      { role: "user", ts: "2026-12-23T00:00:00.000Z", parts: [{ kind: "text", text: "How is fix-cart?" }] },
      { role: "assistant", ts: "2026-12-23T00:00:01.000Z", parts: [{ kind: "text", text: REPLY }] },
    ] });
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: view }));
  window.localStorage.setItem("ovis:collie", String(collie));
  storeSelection("local", start);
  try {
    await page.render(<SettingsProvider><App /></SettingsProvider>);
    await actUntil(() => sockets.length > 0, "the page's connection");
    await act(async () => { const wire = sockets.at(-1)!; wire.open(); wire.snapshot(["machine-events"]); });
    await check({ writes, push: (snapshot) => act(async () => { now = snapshot; sockets.find((wire) => wire.sent.some((frame) => frame.type === "machine-events"))!.read({ type: "machine-event", event: { type: "machines", machines: machines(snapshot) } }); }) });
  } finally {
    await page.render(null);
  }
}

const all = (selector: string, from: ParentNode = page.container): HTMLElement[] => [...from.querySelectorAll<HTMLElement>(selector)];
const paneOf = (slot: HTMLElement): string => (slot.querySelector(".pane-frame.is-current") ?? slot.querySelector("[data-layout-pane]"))?.getAttribute("data-layout-pane") ?? "none";
/** What the slots show, in their order: each one's pane, `*` on the one in use. */
const slots = (): string => all(".pane-slot").map((slot, _, { length }) => paneOf(slot) + (length === 1 || slot.classList.contains("is-active") ? "*" : "")).join(" ");
const shows = (expected: string) => actUntil(() => slots() === expected, `slots "${expected}"`).catch((error: unknown) => { expect(slots()).toBe(expected); throw error; });
const slotOf = (pane: string): HTMLElement => all(".pane-slot").find((slot) => paneOf(slot) === pane)!;
const names = (pane = "c1"): HTMLButtonElement[] => all(".worktree-name", slotOf(pane)) as HTMLButtonElement[];
const chatDrawn = (pane = "c1") => actUntil(() => slotOf(pane)?.querySelector(".markdown code") != null, `the Chat of ${pane}`);
const click = (element: HTMLElement) => act(async () => { element.click(); });
const press = async (worktree: string) => { await chatDrawn(); await click(names().find((name) => name.textContent === worktree)!); };
const pressInside = (pane: string) => act(async () => { slotOf(pane).dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, cancelable: true }) as unknown as Event); });
const close = (pane: string) => all('button[aria-label="Close this half"]', slotOf(pane));
const sidebar = (workspace: string) => click(page.one(`[data-workspace="${workspace}"] .workspace-select`));
const tab = (pane: string) => click(all(`[role="tab"][data-tab-id="${pane}:t"]`)[0]!);

describe("a worktree's name in its Collie's Chat", () => {
  it("is a button that says what it does, in the Collie's own words and nowhere else", async () => {
    await app(async () => {
      await chatDrawn();
      expect(names().map((name) => [name.tagName, name.textContent, name.getAttribute("aria-label"), name.closest("pre, a") === null])).toEqual([
        ["BUTTON", "fix-cart", "Open fix-cart beside this chat", true],
        ["BUTTON", "fix-tax", "Open fix-tax beside this chat", true],
      ]);
      expect(page.container.textContent).toContain("How is fix-cart?");
    });
  });

  it("opens that worktree's agent beside the Collie in its Chat, and the next name takes the same place", async () => {
    await app(async ({ writes }) => {
      await press("fix-cart");
      await shows("c1* o1");
      await chatDrawn("o1");
      expect(names().map((name) => name.getAttribute("aria-current"))).toEqual(["true", null]);
      expect(all(".pane-slot-worktree").map((label) => [paneOf(label.closest<HTMLElement>(".pane-slot")!), label.textContent])).toEqual([["o1", "fix-cart"]]);
      // only the Collie names worktrees
      expect(names("o1")).toEqual([]);
      await press("fix-tax");
      await shows("c1* z1");
      expect(names().map((name) => name.getAttribute("aria-current"))).toEqual([null, "true"]);
      expect(writes.filter((path) => /layout|focus|split|move|tab/.test(path))).toEqual([]);
    });
  });

  it("closes by the pane's ✕, which only that pane has, and by itself with its worktree", async () => {
    await app(async ({ push }) => {
      await press("fix-cart");
      expect(close("c1")).toEqual([]);
      await click(close("o1")[0]!);
      await shows("c1*");
      await press("fix-cart");
      await push(roster({ w1: ["m1", "c1"], w3: ["z1"] }));
      await shows("c1*");
      expect(names().map((name) => name.textContent)).toEqual(["fix-tax"]);
      await push(roster());
      await shows("c1*");
    });
  });

  it("returns the person who was in the pane to the Collie when its worktree goes", async () => {
    await app(async ({ push }) => {
      await press("fix-cart");
      await chatDrawn("o1");
      await pressInside("o1");
      await shows("c1 o1*");
      await push(roster({ w1: ["m1", "c1"], w3: ["z1"] }));
      await shows("c1*");
    });
  });

  it("keeps the keys with the Collie until the person presses inside the pane", async () => {
    await app(async () => {
      await chatDrawn();
      const box = slotOf("c1").querySelector("textarea")!;
      await act(async () => { box.focus(); });
      const name = names()[0]!;
      // a mouse press moves the focus unless it is stopped
      expect(name.dispatchEvent(new page.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }) as unknown as Event)).toBe(false);
      await click(name);
      await chatDrawn("o1");
      expect(slotOf("c1").contains(document.activeElement)).toBe(true);
      await shows("c1* o1");
      await pressInside("o1");
      await shows("c1 o1*");
      await click(close("o1")[0]!);
      await shows("c1*");
    });
  });

  it("shows another view of the pane beside when one is picked, and the Chat again by its name", async () => {
    await app(async () => {
      await press("fix-cart");
      await chatDrawn("o1");
      await click(all('button[aria-label="Show the terminal"]', slotOf("o1"))[0]!);
      expect(slotOf("o1").textContent).not.toContain("Working on");
      await press("fix-tax");
      await press("fix-cart");
      await chatDrawn("o1");
    });
  });
});

describe("the pane beside a Collie and the rest of the page", () => {
  it("is away in another tab or worktree, and there again on coming back", async () => {
    await app(async () => {
      await press("fix-cart");
      await tab("m1");
      await shows("m1*");
      await tab("c1");
      await shows("c1* o1");
      await sidebar("w3");
      await shows("z1*");
      await tab("z1");
      await sidebar("w2");
      // asked for in the sidebar, the worktree itself is shown alone
      await shows("o1*");
    });
  });

  it("is there again after a reload", async () => {
    await app(async () => { await press("fix-tax"); });
    await app(async () => { await shows("c1* z1"); });
  });

  it("is there again after a reload by the person who was inside it", async () => {
    await app(async () => { await press("fix-tax"); await chatDrawn("z1"); await pressInside("z1"); await shows("c1 z1*"); });
    await app(async () => { await shows("c1 z1*"); }, { start: "z1" });
  });

  it("leaves a split the person made as it was", async () => {
    const own = { root: { dir: "row" as const, ratio: 0.7, first: { slot: "a" }, second: { slot: "b" } }, panes: { b: { machineId: "local", paneId: "z1" } }, active: "a" };
    storeSplit(own);
    const kept = (): unknown => JSON.parse(page.window.sessionStorage.getItem("ovis:split")!);
    await app(async () => {
      await shows("m1* z1");
      await tab("c1");
      await shows("c1* z1");
      await press("fix-cart");
      await shows("c1* o1");
      expect(kept()).toEqual(own);
      await click(close("o1")[0]!);
      await shows("c1* z1");
      await press("fix-cart");
      await tab("m1");
      await shows("m1* z1");
    }, { start: "m1" });
    expect(kept()).toEqual(own);
  });

  it("goes to the worktree on a phone, with nothing beside, and Back returns to the Collie", async () => {
    wide = false;
    await app(async () => {
      await chatDrawn();
      expect(names().map((name) => name.getAttribute("aria-label"))).toEqual(["Open fix-cart", "Open fix-tax"]);
      const before = page.window.history.length;
      await press("fix-cart");
      await shows("o1*");
      await chatDrawn("o1");
      expect(page.window.history.length).toBe(before + 1);
      expect(page.window.sessionStorage.getItem("ovis:beside")).toBeNull();
    });
  });

  it("has no names in the Chat of an agent that is no Collie", async () => {
    await app(async () => {
      await chatDrawn("m1");
      expect(all(".worktree-name")).toEqual([]);
    }, { start: "m1", view: "chat" });
  });

  it("does not exist with the switch off", async () => {
    page.window.sessionStorage.setItem("ovis:beside", JSON.stringify([{ machineId: "local", collie: "c1", workspace: "w2", folder: "/w2", pane: "o1", ratio: 0.5, chat: true, inside: false }]));
    await app(async () => {
      await chatDrawn();
      await shows("c1*");
      expect(slotOf("c1").querySelector(".markdown code")?.outerHTML).toBe("<code>fix-cart</code>");
      expect(all(".worktree-name")).toEqual([]);
    }, { collie: false, view: "chat" });
  });
});
