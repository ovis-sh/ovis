import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { act, createElement } from "react";

import type { Machine } from "../../../shared/machines.ts";
import * as Api from "../api.ts";
import { openPage, type Page } from "../page.fixture.ts";
import { SettingsProvider } from "../settings.ts";
import type { AccountPcs, AccountPcsSource } from "./useAccountPcs.ts";

let nextState: "offline" | "ready" = "offline";
const checked: string[] = [];

await mock.module("../api.ts", () => ({
  ...Api,
  checkAccountPcs: async (pcs: readonly { server_id: string }[]) => {
    for (const pc of pcs) checked.push(pc.server_id);
    return { pcs: pcs.map((pc) => ({ server_id: pc.server_id, state: nextState })) };
  },
}));

const { useAccountPcs } = await import("./useAccountPcs.ts");

const OWN_ID = "a".repeat(32);
const OTHER_ID = "b".repeat(32);
const LOCAL_MACHINE = { id: "local", kind: "local", name: "This PC", server_id: OWN_ID } as Machine;

let latest: AccountPcs | undefined;
function Harness({ source, refresh }: { source: AccountPcsSource; refresh: number }) {
  latest = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
  return null;
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn += 1) await act(async () => { await Promise.resolve(); });
};

let page: Page;
beforeEach(() => { page = openPage(); checked.length = 0; nextState = "offline"; latest = undefined; });
afterEach(async () => { await page.close(); });

it("re-checks an account PC that previously answered offline when refresh bumps", async () => {
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [{ server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" }] }),
    admit: async () => {},
  };

  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("offline");

  nextState = "ready";
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID, OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("ready");
});
