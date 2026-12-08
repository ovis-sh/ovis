import { expect, it, mock } from "bun:test";
import type { Machine } from "../../shared/machines.ts";
import type { DesktopKeyPcs } from "../lib/account/desktopPcs.ts";
import * as api from "../lib/api.ts";
import { memoryAccountStore } from "../lib/account/store.ts";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PagePcs } from "./PagePcs.tsx";
import { SidebarAccountPcs } from "./SidebarAccountPcs.tsx";
import { MyPcRows } from "./SettingsDevicesPage.tsx";
import { createDeviceListStore, RelayOrbitMap, RelayOrbitStage } from "./RelayOrbitMap.tsx";

const machines: Machine[] = [{ id: "local", kind: "local", name: "Home", server_id: "a".repeat(32), enabled: true, state: "connected", error: null, snapshot: null }];
const pcs = ["Desk", "Lab"].map((name, i) => ({
  name, server_id: (i ? "c" : "b").repeat(32), server_public_key: "key", relay: "wss://relay.example",
  offline: false, outdated: false, paired: false, linked: false, listed: true, joined: true as const,
  last_seen_at: null, added_at: null,
}));
const noop = () => {};
await mock.module("../lib/api.ts", () => ({
  ...api, fetchMachines: async () => machines, fetchRelay: async () => ({ phase: "online", blocked: null }),
  checkAccountPcs: async (targets: readonly { server_id: string }[]) => ({
    pcs: targets.map(({ server_id }) => ({ server_id, state: server_id === pcs[0]?.server_id ? "ready" : "offline" })),
  }),
}));

it("lists the same account-only PCs with their checked words in the sidebar, My PCs and the map", async () => {
  const page = openPage();
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const source = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs }), account: async () => "acct", admit: async () => {} };
  const devices = createDeviceListStore();
  devices.set([]);
  try {
    await RelayOrbitStage.preload();
    const draw = (roster: Machine[], desktop?: DesktopKeyPcs) => page.render(<SettingsProvider><PagePcs shown desktop={desktop} accountSource={source}>
      <SidebarAccountPcs machines={roster} onAdded={noop} />
      <MyPcRows machines={roster} account="acct" accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} guest={false} watching={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await draw(machines);
    const rows = (selector: string, name: string, state: string) => [...page.container.querySelectorAll(selector)].map(el => [
      el.querySelector(name)?.firstChild?.textContent, el.querySelector(state)?.textContent?.split(" · ")[0],
    ]).sort();
    const expected = [["Desk", "On"], ["Lab", "Off"]];
    expect({
      sidebar: rows(".account-pc-group", ".machine-name", ".machine-state"),
      settings: rows(".my-pcs .devices-row", ".settings-label", ".settings-description"),
      map: rows("[data-orbit-node]", ".relay-orbit-label", ".relay-orbit-sub"),
    }).toEqual({ sidebar: expected, settings: expected, map: expected });
    expect(page.one(".relay-orbit-summary").textContent).toBe("1 of 2 connected");

    // Once one PC is in the roster and the other has its own link, neither needs an account row anywhere.
    const desk: Machine = { id: "desk", name: "Desk", kind: "relay", enabled: true, state: "connected", error: null, snapshot: null,
      relay: { server_id: "b".repeat(32), relay: "wss://relay.example" } };
    const lab = { server_id: "c".repeat(32), name: "Lab" };
    await draw([...machines, desk], { pcs: [lab], status: new Map(), failures: new Map(), accountOff: new Set(), account: "acct", signInAgain: null, recheck: noop, remove: noop, restore: noop });
    expect(page.container.querySelectorAll(".account-pc-group, .my-pcs [data-account-pc]")).toHaveLength(0);
    expect([...page.container.querySelectorAll("[data-orbit-node]")].map(node => node.getAttribute("data-orbit-node")).sort()).toEqual([`link:${lab.server_id}`, "machine:desk"]);
  } finally {
    await page.close();
    globalThis.fetch = savedFetch;
  }
});
