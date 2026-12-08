import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, useSyncExternalStore } from "react";
import type { RelayDevice } from "../../shared/relay-device.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import { MuxProtocolError } from "../../shared/relay-mux.ts";
import type { AppActions } from "../lib/actions.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { installOtherPcs, otherPcId, OtherPcs, type OtherPcTransport } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding } from "../lib/relay/pcStatus.ts";
import { readRemovals } from "../lib/relay/removedPcs.ts";
import { keyIdOf } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { PagePcs } from "./PagePcs.tsx";

const noop = () => {};
const actions = new Proxy({}, { get: () => noop }) as AppActions;
let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(() => page.close());

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`still not so after 4 s: ${what}`);
    await act(() => Bun.sleep(25));
  }
}

/** Every word the sidebar says of the paired PC `Desk`, as a tree's header or as its link row. */
const deskWords = () => [...page.container.querySelectorAll('[aria-label="PC Desk"] .machine-state-word, .shell-pc')]
  .filter((el) => el.matches(".machine-state-word") || el.querySelector(".shell-pc-name")?.textContent === "Desk")
  .map((el) => el.matches(".shell-pc") ? el.querySelector(".shell-pc-off > span:first-child")?.textContent : el.textContent);

/**
 * The hosted page of a PC with one other PC paired, `Desk`, whose tree was left open on an earlier page (its kept fold),
 * as a phone app's page loads after an update: the page's check of Desk answers, as a PC that runs does.
 */
async function hosted(open: () => Promise<OtherPcTransport>, kept: (pc: string) => void = noop) {
  const key = exportPublicKey(generateKeyPair().publicKey);
  const pc = keyIdOf(key)!;
  kept(pc);
  const desk = { server_id: pc, device_id: "dev", server_public_key: key, relay: "wss://relay.example", name: "Desk", label: "this device" } as unknown as RelayDevice;
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const list = spyOn(indexedDeviceStore, "list").mockResolvedValue([desk]);
  const get = spyOn(indexedDeviceStore, "get").mockImplementation(async (id) => id === pc ? desk : undefined);
  const state = { checks: 0, opens: 0 };
  const answered: PcFinding = { kind: "answered", route: "relay", rttMs: 9 };
  const check = spyOn(probes, "checkPc").mockImplementation(async () => { state.checks += 1; return answered; });
  const folds = new Map([[otherPcId(pc), "0"]]);
  let others: OtherPcs | null = null;
  const load = async () => {
    others?.dispose();
    others = new OtherPcs({
      open: () => { state.opens += 1; return open(); },
      events: () => noop,
      hidden: () => false, onVisibility: () => noop, setTimeout: (run) => { queueMicrotask(run); return noop; },
      storage: { getItem: (name) => folds.get(name) ?? null, setItem: (name, value) => { folds.set(name, value); } }, foldKey: (id) => id,
    });
    installOtherPcs(others);
    const current = others;
    function Hosted() {
      const rows = useSyncExternalStore(current.subscribe, current.rows);
      return <PagePcs shown><MachineSidebar machines={[...rows]} actions={actions} selectedMachineId="local" selectedPaneId={null}
        activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} /></PagePcs>;
    }
    await page.render(null);
    await page.render(<SettingsProvider><Hosted /></SettingsProvider>);
  };
  await load();
  return {
    pc, state, load,
    done: async () => { await page.render(null); others?.dispose(); installOtherPcs(null); check.mockRestore(); get.mockRestore(); list.mockRestore(); },
  };
}

const refused = () => Promise.reject(new MuxProtocolError("auth_failed", "this device is not paired"));

it("a PC that removed this device on an older version reads Removed after the update, and nothing opens it by itself", async () => {
  // what the front page of an older version kept when the PC turned this device away (shellState.markRemovedPc)
  const fixture = await hosted(refused, (pc) => window.localStorage.setItem("ovis-removed-pcs", JSON.stringify({ [pc]: "removed" })));
  try {
    await until(() => fixture.state.checks > 0 && deskWords().includes("Removed"), "Desk reads Removed once its check answered");
    expect(deskWords()).not.toContain("On");
    expect(fixture.state.opens).toBe(0);
  } finally { await fixture.done(); }
});

it("a PC that turns this device away as removed is kept so: the page loaded again (an update) reads Removed and opens nothing", async () => {
  const fixture = await hosted(refused);
  try {
    await until(() => deskWords().includes("Removed"), "Desk reads Removed once its open was refused");
    expect(readRemovals()).toEqual([{ server_id: fixture.pc, account: null, why: "revoked", at: expect.any(Number) }]);
    const opens = fixture.state.opens;
    const checks = fixture.state.checks;
    await fixture.load();
    await until(() => fixture.state.checks > checks && deskWords().includes("Removed"), "Desk reads Removed on the new page once its check answered");
    expect(deskWords()).not.toContain("On");
    expect(fixture.state.opens).toBe(opens);
  } finally { await fixture.done(); }
});
