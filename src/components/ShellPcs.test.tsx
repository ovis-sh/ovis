import { afterEach, expect, it } from "bun:test";
import { act, createElement } from "react";

import { bounded } from "../../server/relay/test-helpers.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../shared/relay-server-proof.ts";
import { useDesktopKeyPcs, type KeyPcsDeps } from "../lib/account/desktopPcs.ts";
import { desktopSignedIn } from "../lib/account/desktopSignedIn.test-helpers.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { RelayDeviceStore } from "../lib/relay/device.ts";
import type { AccountOtherPc } from "../lib/relay/otherPcs.ts";
import type { PcFinding, ProbeTarget } from "../lib/relay/pcStatus.ts";
import { createPcSweep } from "../lib/relay/pcSweep.ts";
import { keyIdOf } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ShellPcs, useShellPcs, type ShellPcsDeps } from "./ShellPcs.tsx";

const pair = generateKeyPair();
const office = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay.ovis.sh", name: "Office" };

let page: Page | null = null;
afterEach(async () => { await page?.close(); page = null; });

/** One check of `office`, held until the test answers it. */
function heldCheck() {
  const asked = Promise.withResolvers<void>();
  const unanswered: ((found: PcFinding) => void)[] = [];
  let checks = 0;
  return {
    // a list that never checks the PC fails here, inside the test's own time
    asked: bounded(asked.promise, 3_000),
    checks: () => checks,
    answer: (found: PcFinding) => { const reply = unanswered.shift(); if (reply === undefined) throw new Error("no check is waiting"); reply(found); },
    check: (target: Pick<ProbeTarget, "server_id">): Promise<PcFinding> => {
      if (target.server_id !== office.server_id) throw new Error(`checked ${target.server_id}`);
      checks += 1;
      asked.resolve();
      const reply = Promise.withResolvers<PcFinding>();
      unanswered.push(reply.resolve);
      return reply.promise;
    },
  };
}

type Held = ReturnType<typeof heldCheck>;

/** The desktop app's list: the account read through its own sign-in key, as useDesktopKeyPcs lists and checks it. */
async function desktopList(held: Held, off: boolean): Promise<void> {
  const { deps } = await desktopSignedIn("parity-desk", "fresh");
  const load = async (): Promise<KeyPcsDeps> => ({ ...deps, openable: () => [{ ...office, ...(off ? { off: true as const } : {}) }], check: held.check });
  function Desktop() { return createElement(ShellPcs, useDesktopKeyPcs("links", true, load)); }
  await page!.render(createElement(SettingsProvider, null, createElement(Desktop)));
}

/** The hosted app's list on a PC's page: the account's rows as OtherPcs read them, checked by the sidebar's own sweep. */
async function hostedList(held: Held, off: boolean): Promise<void> {
  const nothingSaved: RelayDeviceStore = {
    list: async () => [], get: async () => undefined,
    remove: async () => {}, update: async () => { throw new Error("the list cannot change pairings"); },
  };
  const load = async (): Promise<ShellPcsDeps> => ({
    store: nothingSaved,
    createPcSweep: (store, view, options) => createPcSweep(store, view, { ...options, probe: async (target) => held.check(target) }),
    keyIdOf,
  });
  const rows: readonly AccountOtherPc[] = [{ server_id: office.server_id, server_public_key: office.server_public_key, name: office.name, relay: office.relay, open: false, off }];
  function Hosted() { return createElement(ShellPcs, useShellPcs(true, true, load, rows)); }
  await page!.render(createElement(SettingsProvider, null, createElement(Hosted)));
}

const surfaces = { desktop: desktopList, hosted: hostedList } as const;

const row = () => page!.container.querySelector(`a[href="/s/${office.server_id}/"]`)?.closest("li") ?? null;
const said = () => ({ state: row()?.getAttribute("data-pc-state") ?? null, checkAgain: row()?.querySelector("button.shell-pc-check") !== null && row() !== null });

const cases: readonly (readonly [string, PcFinding, boolean, { readonly state: string; readonly checkAgain: boolean }])[] = [
  ["the PC answered", { kind: "answered", route: "relay", rttMs: 3 }, false, { state: "on", checkAgain: false }],
  ["the PC answered though the account has not heard from it lately", { kind: "answered", route: "relay", rttMs: 3 }, true, { state: "on", checkAgain: false }],
  ["the relay had nobody for it", { kind: "offline", reason: "pc", at: 1 }, false, { state: "off", checkAgain: true }],
  ["this device's relay failed while the account calls it off", { kind: "offline", reason: "relay", at: 1 }, true, { state: "off", checkAgain: true }],
  ["this device's relay failed", { kind: "offline", reason: "relay", at: 1 }, false, { state: "unknown", checkAgain: true }],
  ["the relay turned this device away", { kind: "offline", reason: "refused", at: 1 }, false, { state: "unknown", checkAgain: true }],
];

for (const [name, list] of Object.entries(surfaces)) {
  it.each(cases)(`the ${name} list says what every list says of an account PC when %s`, async (_, found, off, expected) => {
    page = openPage();
    const held = heldCheck();
    await list(held, off);
    await held.asked;
    await act(async () => { held.answer(found); });
    await act(async () => {});
    expect(said()).toEqual(expected);
  });
}

it.each(Object.entries(surfaces))("the %s list checks an account PC again on Check again, and keeps its row", async (_, list) => {
  page = openPage();
  const held = heldCheck();
  await list(held, false);
  await held.asked;
  await act(async () => { held.answer({ kind: "offline", reason: "relay", at: 1 }); });
  await act(async () => {});
  await act(async () => { row()!.querySelector<HTMLButtonElement>("button.shell-pc-check")!.click(); });
  expect(held.checks()).toBe(2);
  await act(async () => { held.answer({ kind: "answered", route: "relay", rttMs: 3 }); });
  await act(async () => {});
  expect(said()).toEqual({ state: "on", checkAgain: false });
});
