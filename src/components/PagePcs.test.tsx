import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act, useSyncExternalStore } from "react";
import type { Machine } from "../../shared/machines.ts";
import type { RelayDevice } from "../../shared/relay-device.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import type { AppActions } from "../lib/actions.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { installOtherPcs, otherPcId, OtherPcs, routedTransport, type OtherPcEvents, type OtherPcTransport } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding } from "../lib/relay/pcStatus.ts";
import { keyIdOf } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { getTransport, setTransport } from "../lib/transport.ts";
import { RECHECK_HOLD_MS } from "./MachineOffLine.tsx";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { PagePcs } from "./PagePcs.tsx";

const noop = () => {};
const actions = new Proxy({}, { get: () => noop }) as AppActions;
let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(() => page.close());

/** settles until `done` holds, within a deadline: the page's check runs as many turns as the machine's load makes it */
async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`still not so after 4 s: ${what}`);
    await act(() => Bun.sleep(25));
  }
}

/** The hosted page of a PC with one other PC paired, `Desk`, its tree open: its sessions open at once and stay silent until the test speaks for them. */
async function hosted() {
  const key = exportPublicKey(generateKeyPair().publicKey);
  const pc = keyIdOf(key)!;
  const desk = { server_id: pc, device_id: "dev", server_public_key: key, relay: "wss://relay.example", name: "Desk", label: "this device" } as unknown as RelayDevice;
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const list = spyOn(indexedDeviceStore, "list").mockResolvedValue([desk]);
  const get = spyOn(indexedDeviceStore, "get").mockImplementation(async (id) => id === pc ? desk : undefined);
  const state = { found: { kind: "answered", route: "relay", rttMs: 9 } as PcFinding, checks: [] as PcFinding["kind"][], session: null as OtherPcEvents | null, opens: 0, closed: 0 };
  const check = spyOn(probes, "checkPc").mockImplementation(async () => { state.checks.push(state.found.kind); return state.found; });
  const others = new OtherPcs({
    open: async () => { state.opens += 1; return { route: "relay", close: () => { state.closed += 1; }, fetch: async () => Response.json({}) } as unknown as OtherPcTransport; },
    events: (_id, _transport, events) => { state.session = events; return noop; },
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (id) => id,
  });
  others.setFolded(otherPcId(pc), false);
  installOtherPcs(others);
  function Hosted() {
    const rows = useSyncExternalStore(others.subscribe, others.rows);
    return <PagePcs shown><MachineSidebar machines={[...rows]} actions={actions} selectedMachineId="local" selectedPaneId={null}
      activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} /></PagePcs>;
  }
  await page.render(<SettingsProvider><Hosted /></SettingsProvider>);
  await until(() => state.session !== null, "the tree's session opened after the first check answered");
  return {
    state, others,
    done: async () => { await page.render(null); installOtherPcs(null); check.mockRestore(); get.mockRestore(); list.mockRestore(); },
  };
}

const self: Machine = { id: "local", name: "Desk", kind: "local", state: "connected", enabled: true, error: null, snapshot: null };
const word = () => [...page.container.querySelectorAll(".machine-state-word, .shell-pc-off > span:first-child")].map((el) => el.textContent);
const checkAgain = () => [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Check again");

it("checks a PC at once when its open tree loses its session, and reads it Off with Check again when the check finds no PC", async () => {
  const { state, others, done } = await hosted();
  try {
    await act(async () => { state.session!.live(true); state.session!.machines([self]); });
    await until(() => others.rows()[0]?.state === "connected", "the tree connected");
    const before = state.checks.length;
    // the PC goes off: its session is lost, and nothing but a new check can tell that from a reconnect
    state.found = { kind: "offline", reason: "pc", at: Date.now() };
    await act(async () => { state.session!.live(false); });
    await until(() => word().includes("Off"), "the PC reads Off");
    expect(state.checks.slice(before)).toEqual(["offline"]);
    expect(checkAgain()).not.toBeUndefined();
    // a PC that only restarted comes back on the same tree: its session was kept, so it reads On again by itself
    state.found = { kind: "answered", route: "relay", rttMs: 9 };
    await act(async () => { state.session!.live(true); state.session!.machines([self]); });
    await until(() => others.rows()[0]?.state === "connected", "the tree connected again");
    expect({ closed: state.closed, off: word().includes("Off") }).toEqual({ closed: 0, off: false });
  } finally { await done(); }
});

it("offers Check again on a tree whose PC's herdr is away as soon as its roster says so, and opens the PC anew on a press", async () => {
  const { state, done } = await hosted();
  try {
    await act(async () => { state.session!.live(true); state.session!.machines([{ ...self, state: "error", error: "Remote herdr unavailable (502)" }]); });
    await until(() => word().includes("Could not reach this machine") && checkAgain() !== undefined, "the tree's word and its Check again");
    const opened = state.opens;
    await act(async () => checkAgain()!.click());
    await until(() => state.opens === opened + 1, "a new session to the PC");
    expect(state.closed).toBe(1);
  } finally { await done(); }
});

function ownTree() {
  const own = "c".repeat(32);
  page.window.history.replaceState({}, "", `/s/${own}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const previous = getTransport();
  let opens = 0;
  const requests: string[] = [];
  const reopen = () => { opens += 1; };
  const carrier = { ...previous, kind: "relay" as const, unreached: "pc" as const,
    fetch: async (url: string) => { requests.push(url); return new Response(null, { status: 503 }); },
  };
  const useCarrier = (reconnectNow?: () => void) => setTransport(routedTransport(
    { ...carrier, ...(reconnectNow === undefined ? {} : { reconnectNow }) }, { transportOf: () => undefined }));
  const machine = { ...self, server_id: own };
  const draw = (row: Machine, carrierLost = false) => page.render(<SettingsProvider><PagePcs shown={false} carrierLost={carrierLost}>
    <MachineSidebar machines={[row]} actions={actions} selectedMachineId="local" selectedPaneId={null}
      activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop}
      carrierLost={carrierLost ? { at: Date.now(), retry: noop } : null} /></PagePcs></SettingsProvider>);
  const ownCheck = () => page.one('section[aria-label="PC Desk"]').querySelector<HTMLButtonElement>("button.machine-recheck");
  const press = async () => {
    const check = ownCheck();
    expect(check?.textContent).toBe("Check again");
    if (check == null) throw new Error("Missing own PC's Check again");
    await act(async () => check.click());
  };
  return { machine, draw, ownCheck, press, reopen, useCarrier, requests, get opens() { return opens; },
    done: async () => { await page.render(null); setTransport(previous); },
  };
}

it("never reopens a live own carrier whose herdr is away: the own tree offers no Check again there", async () => {
  const tree = ownTree();
  jest.useFakeTimers();
  try {
    // this PC's server could not reach its own herdr (server/machines.ts: the error its herdr connection threw), the page's connection up
    const away = { ...tree.machine, state: "error" as const, error: "connect ENOENT /run/user/1000/herdr/herdr.sock" };
    for (const reopen of [tree.reopen, undefined]) {
      tree.useCarrier(reopen);
      await tree.draw(away);
      expect(tree.ownCheck()).toBeNull();
      expect({ requests: tree.requests.splice(0), opens: tree.opens }).toEqual({ requests: [], opens: 0 });
      await act(async () => { jest.advanceTimersByTime(RECHECK_HOLD_MS); });
    }
  } finally { await tree.done(); jest.useRealTimers(); }
});

it("offers Check again on the relay page's own failed PC and retries its carrier, not another tree", async () => {
  const tree = ownTree();
  jest.useFakeTimers();
  try {
    jest.advanceTimersByTime(2 * RECHECK_HOLD_MS);
    tree.useCarrier(tree.reopen);
    // An unanswered roster can still hold the old connected row after the live carrier's grace elapsed.
    await tree.draw(tree.machine, true);
    expect(word()).toContain("Off");
    await tree.press();
    expect({ requests: tree.requests, opens: tree.opens }).toEqual({ requests: [], opens: 1 });
  } finally { await tree.done(); jest.useRealTimers(); }
});
