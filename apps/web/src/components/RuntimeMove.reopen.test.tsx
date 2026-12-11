import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const CORE: HerdrCoreFacts = { version: "0.1.23", session: "default", running: false };
const plan = { workspaces: [], panes: [], ready: true, revision: "r" };
const reopenable = { pane_id: "p1", agent: "claude", why: "reopenable" };
const running = { pane_id: "p2", agent: "codex", why: "running_on_herdr_core" };
const mixed: MovePlanResponse = { available: true, plan, status: { state: "interrupted", reason: "core_taken", left: [reopenable, running], reopen: true } };
const allRunning: MovePlanResponse = { available: true, plan, status: { state: "interrupted", reason: "core_taken", left: [running, { ...running, pane_id: "p3" }] } };
const reopened: MovePlanResponse = { available: true, plan, status: { state: "interrupted", reason: "reopened", left: [running] } };

let page: Page;
let answer: MovePlanResponse;
let reopens = 0;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalSpy: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;
const globals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  // the dialog's focus trap asks for the window's own classes and animations, as in a browser
  for (const [key, value] of Object.entries({ HTMLElement: page.window.HTMLElement, Element: page.window.Element, Node: page.window.Node, Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  Object.defineProperty(page.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
  reopens = 0;
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    if (url.pathname === "/api/health") return Response.json({ herdr_runtime: facts, web_ui: { boot_id: "boot-1" } });
    if (url.pathname === "/api/runtime/move/reopen" && init?.method === "POST") { reopens++; answer = reopened; return Response.json({ ok: true }); }
    if (url.pathname === "/api/runtime/move") return Response.json(answer);
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  // the dialog's two-second reads are the test's to run: none here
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
const buttons = (): string[] => [...document.body.querySelectorAll<HTMLButtonElement>("button")].map((element) => element.textContent ?? "");
const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent === label) ?? null;
/** the names each group of the result lists, by its class */
const group = (name: string): string[] => [...document.body.querySelectorAll(`.runtime-move-group[data-group="${name}"] .runtime-move-pane-name`)].map((element) => element.textContent ?? "");

async function openResult(): Promise<void> {
  await page.render(<SettingsProvider>
    <RuntimeFacts version="0.48.0" runtime="herdr" core={CORE} facts={facts} bootId="boot-1" onOpenPane={() => {}} />
  </SettingsProvider>);
  await until(() => button("Move…") !== null);
  await act(async () => { button("Move…")!.click(); });
  await until(() => document.body.querySelector('.runtime-move[data-view="result"]') !== null);
}

test("lists each agent by what is true of it, and offers to reopen only those that can be, by count, once", async () => {
  answer = mixed;
  await openResult();
  expect({ reopenable: group("reopenable"), running: group("running") }).toEqual({ reopenable: ["Claude Code"], running: ["Codex"] });
  // pressed twice before the answer comes: one request
  await act(async () => { button("Reopen 1 agent")!.click(); button("Reopen 1 agent")!.click(); });
  await until(() => !buttons().some((label) => label.startsWith("Reopen")));
  expect(reopens).toBe(1);
  expect(group("running")).toEqual(["Codex"]);
});

test("offers no reopen while every listed agent still runs on herdr-core", async () => {
  answer = allRunning;
  await openResult();
  expect(group("running")).toEqual(["Codex", "Codex"]);
  expect(buttons().filter((label) => label.startsWith("Reopen"))).toEqual([]);
});
