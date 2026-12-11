import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

const servingHerdr = (switchTo: "herdr-core" | null): HerdrRuntimeFacts => ({
  serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: switchTo, locked: null,
});
const CORE: HerdrCoreFacts = { version: "0.1.23", session: "default", running: false };
const NO_CORE: HerdrCoreFacts = { version: null, session: "default", running: false };

const MOVE_OFFERED: MovePlanResponse = {
  available: true,
  status: { state: "idle" },
  plan: {
    workspaces: [{ workspace_id: "w1", name: "web", tabs: [{ tab_id: "t1", name: "1", root: { pane: "p1" } }] }],
    panes: [{ pane_id: "p1", cwd: "/home/me/web", name: null, verdict: { kind: "shell" } }],
    ready: true,
    revision: "r1",
  },
};
const NO_MOVE: MovePlanResponse = { available: false, reason: "herdr_app", status: { state: "idle" } };
const INSTALL_OFFERED: MovePlanResponse = { available: false, reason: "no_herdr_core", install: { version: "0.1.23" }, status: { state: "idle" } };

let page: Page;
let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let requests: string[];
/** resolves once the page has read the move answer: what follows it is promise steps only, flushed in act */
let moveRead: Promise<void>;

const descriptors = new Map<string, PropertyDescriptor | undefined>();
beforeEach(() => {
  page = openPage();
  requests = [];
  // the dialogs' focus trap and sheet code read these as globals
  for (const [key, value] of Object.entries({ HTMLElement: page.window.HTMLElement, Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
});
afterEach(async () => {
  try { await page.close(); } finally {
    fetch.mockRestore();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  }
});

async function mount(facts: HerdrRuntimeFacts, core: HerdrCoreFacts, move: MovePlanResponse) {
  let read!: () => void;
  moveRead = new Promise((resolve) => { read = resolve; });
  fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    switch (url.pathname) {
      case "/api/health": return Response.json({ herdr_runtime: facts, web_ui: { boot_id: "boot-1" } });
      case "/api/runtime/move": {
        const response = Response.json(move);
        const json = response.json.bind(response);
        return Object.assign(response, { json: async () => { const body: unknown = await json(); read(); return body; } });
      }
      case "/api/runtime/move/install": return new Response(null, { status: 204 });
      default: throw new Error(`Unexpected request: ${url.href}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  await page.render(<SettingsProvider>
    <RuntimeFacts version="0.48.0" runtime="herdr" core={core} facts={facts} bootId="boot-1" onOpenPane={() => {}} />
  </SettingsProvider>);
  await act(async () => { await moveRead; });
}

function coreRowButton(): HTMLButtonElement {
  const row = [...page.container.querySelectorAll(".settings-row")].find((element) => element.querySelector(".settings-label")?.textContent === "herdr-core");
  const button = row?.querySelector<HTMLButtonElement>("button.btn");
  if (!button) throw new Error("the herdr-core row has no button");
  return button;
}
const moveDialog = () => page.window.document.querySelector('[role="dialog"].runtime-move');
const switchConfirm = () => page.window.document.querySelector('[role="alertdialog"]');

describe("Settings → Runtime on a PC serving herdr TUI", () => {
  it("opens the move from the herdr-core row when the move is offered, and draws no second row for it", async () => {
    await mount(servingHerdr("herdr-core"), CORE, MOVE_OFFERED);
    await act(async () => { coreRowButton().click(); });
    expect(moveDialog()).not.toBeNull();
    expect(switchConfirm()).toBeNull();
    expect(page.container.querySelectorAll(".settings-row")).toHaveLength(2);
  });

  it("still offers the plain switch from inside the move's plan", async () => {
    await mount(servingHerdr("herdr-core"), CORE, MOVE_OFFERED);
    await act(async () => { coreRowButton().click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>(".runtime-move-switch-only")!.click(); });
    expect(moveDialog()).toBeNull();
    expect(switchConfirm()).not.toBeNull();
  });

  it("asks to switch from the herdr-core row when no move is offered", async () => {
    await mount(servingHerdr("herdr-core"), CORE, NO_MOVE);
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).not.toBeNull();
    expect(moveDialog()).toBeNull();
  });

  it("installs herdr-core from its own row when the install and move is offered", async () => {
    await mount(servingHerdr(null), NO_CORE, INSTALL_OFFERED);
    await act(async () => { coreRowButton().click(); });
    expect(requests).toContain("POST /api/runtime/move/install");
    expect(switchConfirm()).toBeNull();
    expect(page.container.querySelectorAll(".settings-row")).toHaveLength(2);
  });
});
