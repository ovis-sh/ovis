import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeMove } from "./RuntimeMove.tsx";

const plan = { workspaces: [], panes: [], ready: true, revision: "r" };
const withRunning: MovePlanResponse = { available: true, plan, status: { state: "idle" }, previous: { checked: true, shells: 0, running: [{ command: "sleep", cwd: "/w/one" }], others: 0 } };
const nothingLeft: MovePlanResponse = { available: true, plan, status: { state: "idle" } };

let page: Page;
let answers: MovePlanResponse[];
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalSpy: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;
let clearSpy: ReturnType<typeof spyOn<typeof globalThis, "clearInterval">>;
/** the repeating timers the component asked for: held here, and run by the test itself */
let polls: { id: number; ms: number | undefined; run: () => void }[];
const cleared: unknown[] = [];

beforeEach(() => {
  page = openPage();
  answers = [];
  polls = [];
  cleared.length = 0;
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/runtime/move")) return Response.json(answers.length > 1 ? answers.shift() : answers[0]);
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  intervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms?: number) => {
    const id = 1000 + polls.length;
    polls.push({ id, ms, run });
    return id;
  }) as unknown as typeof setInterval);
  clearSpy = spyOn(globalThis, "clearInterval").mockImplementation(((id: unknown) => { cleared.push(id); }) as typeof clearInterval);
});
afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  intervalSpy.mockRestore();
  clearSpy.mockRestore();
});

/** lets the answers the component asked for arrive, a bounded number of turns, until `shown` holds */
async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}
const text = (): string => page.container.textContent ?? "";

test("reads the plan again while the earlier-move row shows, and shows the move once nothing is left, without a remount", async () => {
  answers = [withRunning, nothingLeft];
  await page.render(<SettingsProvider><RuntimeMove bootId={null} hidden={false} /></SettingsProvider>);
  await until(() => text().includes("An earlier move left one terminal running on herdr-core"));
  expect(text()).not.toContain("Move…");
  // the row has no End for a program it leaves alone: only reading the plan again can show it is gone
  const poll = polls.find((entry) => entry.ms === 2000);
  expect(poll).toBeDefined();
  await act(async () => { poll!.run(); });
  await until(() => text().includes("Move…"));
  expect(text()).not.toContain("An earlier move left");
  // gone from the page, it reads no more
  await page.render(<SettingsProvider>{null}</SettingsProvider>);
  expect(cleared).toContain(poll!.id);
});

test("keeps the move blocked while the plan read again still lists an earlier move's terminals", async () => {
  answers = [withRunning];
  await page.render(<SettingsProvider><RuntimeMove bootId={null} hidden={false} /></SettingsProvider>);
  await until(() => text().includes("An earlier move left one terminal running on herdr-core"));
  const poll = polls.find((entry) => entry.ms === 2000);
  expect(poll).toBeDefined();
  await act(async () => { poll!.run(); });
  await until(() => fetchSpy.mock.calls.filter((call) => String(call[0]).includes("/api/runtime/move")).length >= 2);
  expect(text()).toContain("An earlier move left one terminal running on herdr-core");
  expect(text()).not.toContain("Move…");
});
