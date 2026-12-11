import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlan, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { restartState } from "../lib/runtimeSwitch.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

/** the desktop app's own server: herdr-core, locked, and herdr's TUI running beside it with work to bring in */
const facts: HerdrRuntimeFacts = { serving: "herdr-core", source: "env", tui: { installed: true, running: true }, app_installed: false, switch_to: null, locked: "desktop" };
const CORE: HerdrCoreFacts = { version: "0.1.23", session: "ovis", running: true };
const plan: MovePlan = {
  workspaces: [{ workspace_id: "w1", name: "web", tabs: [{ tab_id: "t1", name: "1", root: { split: "right", ratio: 0.5, first: { pane: "p1" }, second: { pane: "p2" } } }] }],
  panes: [
    { pane_id: "p1", cwd: "/w/web", name: null, verdict: { kind: "shell" } },
    { pane_id: "p2", cwd: "/w/web", name: null, verdict: { kind: "needs_you", agent: "claude" } },
  ],
  ready: false,
  revision: "r",
};

let page: Page;
let answer: MovePlanResponse;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalSpy: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;
const globals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  for (const [key, value] of Object.entries({ HTMLElement: page.window.HTMLElement, Element: page.window.Element, Node: page.window.Node, Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  Object.defineProperty(page.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    if (url.pathname === "/api/health") return Response.json({ herdr_runtime: facts, web_ui: { boot_id: "boot-1" } });
    if (url.pathname === "/api/runtime/move") return Response.json(answer);
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  intervalSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as unknown as typeof setInterval);
});
afterEach(async () => {
  await page.close();
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  globals.clear();
  fetchSpy.mockRestore();
  intervalSpy.mockRestore();
});

async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}
const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent === label) ?? null;
const dialog = () => document.body.querySelector<HTMLElement>(".runtime-move[role=dialog]");
const text = (): string => document.body.textContent ?? "";

/** `label`: the row's button as the import's state names it */
async function open(label = "Bring in…"): Promise<void> {
  await page.render(<SettingsProvider>
    <RuntimeFacts version="0.1.23" runtime="herdr-core" core={CORE} facts={facts} bootId="boot-1" onOpenPane={() => {}} />
  </SettingsProvider>);
  await until(() => button(label) !== null);
  await act(async () => { button(label)!.click(); });
  await until(() => dialog() !== null);
}

test("offers bringing herdr's work in from the herdr TUI row of the desktop app, with the plan and no switch", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "idle" } };
  await open();
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Bring herdr's work into the app");
  expect(button("Switch the view only, without moving")).toBeNull();
  expect(button("Bring everything in once all work is done")).not.toBeNull();
  expect(text()).toContain("End it yourself");
});

test("while it waits, asks the person to close each agent in herdr, and opens no pane the app does not have", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "waiting", revision: "r" } };
  await open("Waiting…");
  expect(dialog()?.dataset["view"]).toBe("waiting");
  expect(text()).toContain("Close each agent marked above in herdr yourself");
  expect(button("Open the agent's pane")).toBeNull();
});

test("says the work runs in the app once done, and waits for no restart", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "done" } };
  await open();
  expect(dialog()?.dataset["view"]).toBe("done");
  expect(text()).toContain("herdr's work now runs in the app.");
  // a move's end follows the server's restart onto herdr-core (awaitRestart); nothing restarts for an import
  expect(restartState()).toBeNull();
  expect(text()).not.toContain("Restarting Ovis");
});
