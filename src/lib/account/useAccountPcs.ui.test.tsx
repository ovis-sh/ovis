import { afterEach, beforeEach, expect, it, jest, mock } from "bun:test";
import { act, createElement } from "react";

import type { Machine } from "../../../shared/machines.ts";
import * as Api from "../api.ts";
import { openPage, type Page } from "../page.fixture.ts";
import { SettingsProvider } from "../settings.ts";
import type { AccountPcs, AccountPcsSource } from "./useAccountPcs.ts";

let nextState: "offline" | "unreachable" | "ready" = "offline";
const checked: string[] = [];
let inFlight = 0;
let maxInFlight = 0;
let holdChecks = false;
const held: (() => void)[] = [];

await mock.module("../api.ts", () => ({
  ...Api,
  checkAccountPcs: async (pcs: readonly { server_id: string }[]) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    for (const pc of pcs) checked.push(pc.server_id);
    if (holdChecks) await new Promise<void>((resolve) => { held.push(resolve); });
    inFlight -= 1;
    return { pcs: pcs.map((pc) => ({ server_id: pc.server_id, state: nextState })) };
  },
}));

const { ACCOUNT_PC_RETRY_GAP_MS, useAccountPcs } = await import("./useAccountPcs.ts");

const OWN_ID = "a".repeat(32);
const OTHER_ID = "b".repeat(32);
const LOCAL_MACHINE = { id: "local", kind: "local", name: "This PC", server_id: OWN_ID } as Machine;

let latest: AccountPcs | undefined;
function Harness({ source, refresh }: { source: AccountPcsSource; refresh: number }) {
  latest = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
  return null;
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 25; turn += 1) await act(async () => { await Promise.resolve(); });
};

let page: Page;
beforeEach(() => {
  jest.useFakeTimers();
  page = openPage();
  checked.length = 0;
  nextState = "offline";
  inFlight = 0;
  maxInFlight = 0;
  holdChecks = false;
  held.length = 0;
  latest = undefined;
});
afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

it("recovers an account PC across offline -> unreachable -> ready on cooled-down refreshes", async () => {
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [{ server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" }] }),
    admit: async () => {},
  };

  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("offline");

  // immediate focus refresh inside cooldown does not re-check
  nextState = "unreachable";
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID]);

  // after cooldown, offline PC is re-checked and transitions to unreachable
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID, OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("unreachable");

  // after another cooldown, unreachable PC is re-checked and transitions to ready
  nextState = "ready";
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 3 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID, OTHER_ID, OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("ready");
});

it("bounds concurrency, coalesces rapid focus refreshes, and rotates excess offline PCs across windows", async () => {
  const pcs = Array.from({ length: 11 }, (_, index) => ({
    server_id: index.toString(16).padStart(32, "0"),
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: `PC ${index}`,
  }));
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs }),
    admit: async () => {},
  };

  // bounded concurrency (at most 2 in flight at once)
  holdChecks = true;
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(maxInFlight).toBe(2);
  expect(checked).toHaveLength(2);
  // finish the two held checks in order before releasing the rest
  const initialTwo = held.splice(0);
  holdChecks = false;
  for (const done of initialTwo) done();
  await flush();
  expect(checked).toHaveLength(11);

  // two rapid focus refreshes within the minute issue 0 retries (not 33!)
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
  await flush();
  expect(checked).toHaveLength(11);

  // after 1 minute, at most 8 PCs are retried
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 3 }) }));
  await flush();
  expect(checked).toHaveLength(19);
  const firstBatch = checked.slice(11, 19);
  expect(firstBatch).toEqual(pcs.slice(0, 8).map((pc) => pc.server_id));

  // after another minute, rotation covers the remaining 3 PCs (so all 11 offline PCs are checked across two windows)
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 4 }) }));
  await flush();
  expect(checked).toHaveLength(27);
  const secondBatch = checked.slice(19, 27);
  for (const pc of pcs.slice(8, 11)) expect(secondBatch).toContain(pc.server_id);
  expect(new Set([...firstBatch, ...secondBatch]).size).toBe(11);
});
