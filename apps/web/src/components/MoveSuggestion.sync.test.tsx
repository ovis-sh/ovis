import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import { keepMoveAnswer, type SharedPreferences } from "../../../../packages/protocol/preferences.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { usePreferencesSync } from "../lib/preferencesSync.ts";
import { SettingsProvider, useSettings } from "../lib/settings.ts";
import { MoveSuggestion } from "./MoveSuggestion.tsx";

const offered: MovePlanResponse = { available: true, plan: { workspaces: [], panes: [{ pane_id: "p1", cwd: "/w", name: null, verdict: { kind: "shell" } }], ready: true, revision: "r" }, status: { state: "idle" } };

/** two PCs a hosted shell reaches under one origin, each with the shared preferences its server keeps */
type Pc = "A" | "B";
let servers: Record<Pc, SharedPreferences>;
let current: Pc;
let reads: number;
let page: Page;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const domGlobals = ["HTMLElement", "Element", "Node"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

function browser(): void {
  page = openPage();
  for (const key of domGlobals) {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  }
}

beforeEach(() => {
  servers = { A: { revision: 1, state_id: "a".repeat(32), settings: {}, muted_panes: [] }, B: { revision: 1, state_id: "b".repeat(32), settings: {}, muted_panes: [] } };
  current = "A";
  reads = 0;
  browser();
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    const method = init?.method ?? "GET";
    const held = servers[current];
    if (url.pathname === "/api/preferences" && method === "GET") return Response.json(held);
    if (url.pathname === "/api/preferences" && method === "PUT") {
      const body = (typeof init?.body === "string" ? JSON.parse(init.body) : { settings: {} }) as { settings: SharedPreferences["settings"] };
      const change = keepMoveAnswer({ settings: body.settings }, held.settings.moveSuggestionDismissed === true);
      servers[current] = { ...held, revision: held.revision + 1, settings: { ...held.settings, ...change.settings } };
      return Response.json(servers[current]);
    }
    if (url.pathname === "/api/runtime/move" && method === "GET") { reads++; return Response.json(offered); }
    if (url.pathname === "/api/runtime/move-suggestion") return Response.json({ tried: false });
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
});
afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}

let known = false;
let dismissed: boolean | null = null;
/** the app's own wiring: the shared preferences' sync, and the suggestion enabled once they are known */
function Wired() {
  const sync = usePreferencesSync(true);
  known = sync.known;
  dismissed = useSettings().settings.moveSuggestionDismissed;
  return <MoveSuggestion enabled={sync.known} onStarted={() => {}} />;
}
const render = (key: string) => { known = false; dismissed = null; return page.render(<SettingsProvider key={key}><Wired /></SettingsProvider>); };
const phase = () => page.container.ownerDocument.querySelector<HTMLElement>("[data-move-suggestion]")?.dataset["moveSuggestion"] ?? null;
const notNow = async () => {
  const button = [...page.container.querySelectorAll<HTMLButtonElement>("[data-testid=move-suggestion] button")].find((each) => each.textContent === "Not now");
  await act(async () => { button!.click(); });
  // the page goes (a reload, or the hosted shell opening another PC): what is unsent leaves now, to this page's server
  await act(async () => { page.window.dispatchEvent(new page.window.Event("pagehide")); });
};

test("Not now on PC A reaches A's server, and A reloaded neither shows the line nor asks for the plan", async () => {
  await render("a");
  await until(() => phase() === "shown");
  await notNow();
  await until(() => servers.A.settings.moveSuggestionDismissed === true);
  const before = reads;
  await render("a-reloaded");
  await until(() => known && dismissed === true);
  expect(phase()).toBe("off");
  expect(reads).toBe(before);
});

test("A's answer, kept under the origin, hides nothing on PC B, which never answered", async () => {
  await render("a");
  await until(() => phase() === "shown");
  await notNow();
  await until(() => servers.A.settings.moveSuggestionDismissed === true);
  current = "B";
  await render("b");
  await until(() => phase() === "shown");
  expect(dismissed).toBe(false);
  expect("moveSuggestionDismissed" in servers.B.settings).toBe(false);
});

test("a second browser on PC A takes A's answer from A and asks for no plan", async () => {
  servers.A = { ...servers.A, revision: 2, settings: { moveSuggestionDismissed: true } };
  await render("other-browser");
  await until(() => known && dismissed === true);
  expect(phase()).toBe("off");
  expect(reads).toBe(0);
});
