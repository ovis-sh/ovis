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
let reads = 0;
let starts: unknown[] = [];
let installs = 0;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const domGlobals = ["HTMLElement", "Element", "Node"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  for (const key of domGlobals) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  }
  answers = [offered];
  reads = 0;
  starts = [];
  installs = 0;
  started = 0;
  dismissed = null;
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.pathname === "/api/runtime/move" && method === "GET") { reads++; return Response.json(answers.length > 1 ? answers.shift() : answers[0]); }
    if (url.pathname === "/api/runtime/move" && method === "POST") { starts.push(typeof init?.body === "string" ? JSON.parse(init.body) : null); return Response.json({ accepted: true }, { status: 202 }); }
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
  for (let turn = 0; turn < 100 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}
/** lets every answer already asked for arrive */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await act(async () => { await Promise.resolve(); });
}

const line = () => page.container.ownerDocument.querySelector("[data-testid=move-suggestion]");
const confirm = () => page.container.ownerDocument.querySelector("[data-testid=move-suggestion-confirm]");
const button = (root: Element | null, label: string) => [...root?.querySelectorAll<HTMLButtonElement>("button") ?? []].find((each) => each.textContent === label || each.getAttribute("aria-label") === label) ?? null;
const click = async (target: HTMLButtonElement | null) => {
  expect(target).not.toBeNull();
  await act(async () => { target!.click(); });
};

let dismissed: boolean | null = null;
function Probe() {
  dismissed = useSettings().settings.moveSuggestionDismissed;
  return null;
}
let started = 0;
const render = (enabled = true, key = "a") => page.render(<SettingsProvider key={key}>
  <Probe />
  <MoveSuggestion enabled={enabled} onStarted={() => { started++; }} />
</SettingsProvider>);

test("suggests the move once where it is offered, with Move… and Not now", async () => {
  await render();
  await until(() => line() !== null);
  expect(page.container.ownerDocument.querySelectorAll("[data-testid=move-suggestion]").length).toBe(1);
  expect(button(line(), "Move…")).not.toBeNull();
  expect(button(line(), "Not now")).not.toBeNull();
  expect(dismissed).toBe(false);
});

test.each([["Not now"], ["Dismiss"]])("%s records the dismissal, so a reload shows it no more and asks for no plan", async (label) => {
  await render();
  await until(() => line() !== null);
  await click(button(line(), label));
  expect(line()).toBeNull();
  expect(dismissed).toBe(true);
  // a reload: a fresh settings provider reading what this page saved
  const before = reads;
  await render(true, "reloaded");
  await settle();
  expect(dismissed).toBe(true);
  expect(line()).toBeNull();
  expect(reads).toBe(before);
});

const refused = (reason: "not_herdr" | "no_herdr_core" | "runtime_locked" | "herdr_app"): MovePlanResponse => ({ available: false, reason, status: { state: "idle" } });
test.each([
  ["Windows or the desktop app (the runtime is locked)", refused("runtime_locked")],
  ["a PC already on herdr-core", refused("not_herdr")],
  ["a PC with the Herdr app", refused("herdr_app")],
  ["no herdr-core and no install offered", refused("no_herdr_core")],
  ["a move already waiting", { available: true, plan, status: { state: "waiting", revision: "rev-1" } } satisfies MovePlanResponse],
  ["an earlier move that was rolled back", { available: true, plan, status: { state: "rolled_back", reason: "agent_busy", left: [] } } satisfies MovePlanResponse],
  ["an earlier move's terminals still on herdr-core", { available: true, plan, status: { state: "idle" }, previous: { checked: true, shells: 1, running: [], others: 0 } } satisfies MovePlanResponse],
] as const)("never suggests it for %s", async (_case, answer) => {
  answers = [answer];
  await render();
  await until(() => reads > 0);
  await settle();
  expect(line()).toBeNull();
  expect(dismissed).toBe(false);
});

test("never suggests it, nor asks, while it is not enabled (another PC selected, the setup guide open)", async () => {
  await render(false);
  await settle();
  expect(line()).toBeNull();
  expect(reads).toBe(0);
});

test("Move… asks once what moves and what does not, then starts the existing move with one request", async () => {
  await render();
  await until(() => line() !== null);
  await click(button(line(), "Move…"));
  // answered: it is never suggested again, whatever the confirm's answer
  expect(dismissed).toBe(true);
  expect(line()).toBeNull();
  await until(() => confirm() !== null);
  expect(confirm()?.getAttribute("role")).toBe("dialog");
  expect(confirm()?.textContent).toContain("Claude Code");
  expect(starts).toEqual([]);
  await click(button(confirm(), "Move to herdr-core"));
  await until(() => started === 1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
  expect(confirm()).toBeNull();
});

test("Cancel in the confirm starts nothing, and the suggestion stays answered", async () => {
  await render();
  await until(() => line() !== null);
  await click(button(line(), "Move…"));
  await until(() => confirm() !== null);
  await click(button(confirm(), "Cancel"));
  expect(confirm()).toBeNull();
  expect(starts).toEqual([]);
  expect(started).toBe(0);
  expect(dismissed).toBe(true);
});

test("with no herdr-core yet, the confirm installs it, reads the plan and starts the move once", async () => {
  answers = [installOffered, offered];
  await render();
  await until(() => line() !== null);
  await click(button(line(), "Move…"));
  await until(() => confirm() !== null);
  await click(button(confirm(), "Move to herdr-core"));
  await until(() => started === 1);
  expect(installs).toBe(1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
});
