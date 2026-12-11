import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { MovePlan, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider, useSettings } from "../lib/settings.ts";
import { MoveSuggestion } from "./MoveSuggestion.tsx";

const plan: MovePlan = {
  workspaces: [],
  panes: [
    { pane_id: "p1", cwd: "/w/one", name: null, verdict: { kind: "shell" } },
    { pane_id: "p2", cwd: "/w/one", name: null, verdict: { kind: "shell" } },
    { pane_id: "p3", cwd: "/w/two", name: null, verdict: { kind: "fresh", agent: "claude" } },
  ],
  ready: true,
  revision: "rev-1",
};
const offered: MovePlanResponse = { available: true, plan, status: { state: "idle" } };
const installOffered: MovePlanResponse = { available: false, reason: "no_herdr_core", install: { version: "0.1.23" }, status: { state: "idle" } };

let page: Page;
let answers: MovePlanResponse[];
let tried: boolean;
let reads = 0;
let starts: unknown[] = [];
let installs = 0;
/** set by a test to hold the start's answer until it says so */
let holdStart: Promise<void> | null = null;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const domGlobals = ["HTMLElement", "Element", "Node", "KeyboardEvent"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  for (const key of domGlobals) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  }
  answers = [offered];
  tried = false;
  reads = 0;
  starts = [];
  installs = 0;
  holdStart = null;
  started = 0;
  dismissed = null;
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.pathname === "/api/runtime/move" && method === "GET") { reads++; return Response.json(answers.length > 1 ? answers.shift() : answers[0]); }
    if (url.pathname === "/api/runtime/move-suggestion" && method === "GET") return Response.json({ tried });
    if (url.pathname === "/api/runtime/move" && method === "POST") {
      starts.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      if (holdStart !== null) await holdStart;
      return Response.json({ accepted: true }, { status: 202 });
    }
    if (url.pathname === "/api/runtime/move/install" && method === "POST") { installs++; return Response.json({ installed: true }); }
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

/** lets the answers the page asked for arrive, a bounded number of turns, until `shown` holds */
async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}

const doc = () => page.container.ownerDocument;
/** what the suggestion made of the server's answers: off, asking, none, shown or confirming */
const phase = () => doc().querySelector<HTMLElement>("[data-move-suggestion]")?.dataset["moveSuggestion"] ?? null;
const line = () => doc().querySelector("[data-testid=move-suggestion]");
const confirm = () => doc().querySelector("[data-testid=move-suggestion-confirm]");
const button = (root: Element | null, label: string) => [...root?.querySelectorAll<HTMLButtonElement>("button") ?? []].find((each) => each.textContent === label || each.getAttribute("aria-label") === label) ?? null;
const click = async (target: HTMLButtonElement | null) => {
  expect(target).not.toBeNull();
  await act(async () => { target!.click(); });
};
const escape = async () => { await act(async () => { page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }); };

let dismissed: boolean | null = null;
let answer: (() => void) | null = null;
function Probe() {
  const { settings, update } = useSettings();
  dismissed = settings.moveSuggestionDismissed;
  answer = () => update({ moveSuggestionDismissed: true });
  return null;
}
let started = 0;
const render = (key = "a") => page.render(<SettingsProvider key={key}>
  <Probe />
  <MoveSuggestion enabled onStarted={() => { started++; }} />
  <button type="button">Next control</button>
</SettingsProvider>);
const openConfirm = async () => {
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), "Move…"));
  expect(phase()).toBe("confirming");
};

test("suggests the move once where it is offered, with Move… and Not now", async () => {
  await render();
  await until(() => phase() === "shown");
  expect(doc().querySelectorAll("[data-testid=move-suggestion]").length).toBe(1);
  expect(button(line(), "Move…")).not.toBeNull();
  expect(button(line(), "Not now")).not.toBeNull();
  expect(dismissed).toBe(false);
});

test.each([["Not now"], ["Dismiss"]])("%s records the dismissal and hides the line", async (label) => {
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), label));
  expect(line()).toBeNull();
  expect(dismissed).toBe(true);
});

const refused = (reason: "not_herdr" | "no_herdr_core" | "runtime_locked" | "herdr_app"): MovePlanResponse => ({ available: false, reason, status: { state: "idle" } });
test.each([
  ["Windows or the desktop app's own server (the runtime is locked)", refused("runtime_locked"), false],
  ["a PC already on herdr-core", refused("not_herdr"), false],
  ["a PC with the Herdr app", refused("herdr_app"), false],
  ["no herdr-core and no install offered", refused("no_herdr_core"), false],
  ["a move already waiting", { available: true, plan, status: { state: "waiting", revision: "rev-1" } } satisfies MovePlanResponse, false],
  ["an earlier move that was rolled back", { available: true, plan, status: { state: "rolled_back", reason: "agent_busy", left: [] } } satisfies MovePlanResponse, false],
  ["an earlier move's terminals still on herdr-core", { available: true, plan, status: { state: "idle" }, previous: { checked: true, shells: 1, running: [], others: 0 } } satisfies MovePlanResponse, false],
  ["a done move, switched back with its terminals closed (idle, nothing left, a journal kept)", offered, true],
] as const)("never suggests it for %s", async (_case, given, journal) => {
  answers = [given];
  tried = journal;
  await render();
  await until(() => phase() === "none");
  expect(line()).toBeNull();
  expect(dismissed).toBe(false);
});

/** sets what the page is: its user agent, the hosted shell's marker, the desktop app's account bridge */
function surface(kind: "desktop" | "desktop-pc-page" | "relay-shell" | "phone"): void {
  const agent = kind === "phone" ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"
    : kind === "desktop" ? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Ovis/0.6.0 Chrome/130.0 Electron/33.0.0 Safari/537.36" : null;
  if (agent !== null) Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: agent });
  if (kind === "desktop-pc-page") {
    Object.defineProperty(page.window, "ovisAccount", { configurable: true, value: { service: "https://account.ovis.sh", start: () => {}, open: () => {} } });
    page.window.history.replaceState(null, "", "/s/0123456789abcdef0123456789abcdef/");
  }
  if (kind === "relay-shell") {
    const meta = doc().createElement("meta");
    meta.setAttribute("name", "ovis-shell");
    meta.setAttribute("content", "relay");
    doc().head.append(meta);
  }
}

test.each([["desktop"], ["desktop-pc-page"], ["relay-shell"]] as const)("never suggests it, nor asks, on the %s surface, though the app enables it", async (kind) => {
  surface(kind);
  await render();
  expect(phase()).toBe("off");
  await act(async () => { await Promise.resolve(); });
  expect(reads).toBe(0);
  expect(line()).toBeNull();
});

test("a phone's browser on the PC's own page gets the suggestion", async () => {
  surface("phone");
  await render();
  await until(() => phase() === "shown");
});

test("Move… asks once what moves and what does not, then starts the existing move with one request", async () => {
  await openConfirm();
  expect(line()).toBeNull();
  expect(confirm()?.getAttribute("role")).toBe("dialog");
  expect(confirm()?.textContent).toContain("Claude Code");
  expect(dismissed).toBe(false);
  expect(starts).toEqual([]);
  await click(button(confirm(), "Move to herdr-core"));
  await until(() => started === 1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
  expect(dismissed).toBe(true);
  expect(confirm()).toBeNull();
});

test("presses on the confirm before its answer send one start, and nothing closes it meanwhile", async () => {
  let release = () => {};
  holdStart = new Promise((resolve) => { release = resolve; });
  await openConfirm();
  const go = button(confirm(), "Move to herdr-core");
  await act(async () => { go!.click(); go!.click(); });
  await until(() => starts.length === 1);
  await escape();
  await act(async () => { button(confirm(), "Cancel")?.click(); button(confirm(), "Close")?.click(); });
  expect(confirm()).not.toBeNull();
  await act(async () => { release(); });
  await until(() => started === 1);
  expect(starts.length).toBe(1);
  expect(confirm()).toBeNull();
});

test("an answer another device gave closes the confirm open here, which then starts nothing", async () => {
  await openConfirm();
  await act(async () => { answer!(); });
  expect(confirm()).toBeNull();
  expect(starts).toEqual([]);
  expect(started).toBe(0);
});

test("Escape closes the confirm from its first focus, starts nothing, records the answer and leaves the focus on the next control", async () => {
  await openConfirm();
  const next = button(page.container, "Next control");
  Object.defineProperty(next, "getClientRects", { configurable: true, value: () => [new page.window.DOMRect(0, 0, 80, 24)] });
  expect(doc().activeElement?.textContent).toBe("Cancel");
  await escape();
  expect(confirm()).toBeNull();
  expect(starts).toEqual([]);
  expect(dismissed).toBe(true);
  expect(doc().activeElement?.textContent).toBe("Next control");
});

test("with no herdr-core yet, the confirm installs it, reads the plan and starts the move once", async () => {
  answers = [installOffered, offered];
  await openConfirm();
  await click(button(confirm(), "Move to herdr-core"));
  await until(() => started === 1);
  expect(installs).toBe(1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
});
