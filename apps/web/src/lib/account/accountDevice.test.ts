import { expect, it } from "bun:test";
import type { RelayDevice, RelayDeviceStore } from "../relay/device.ts";
import { accountDevice, withAccountDevice, type PcSuites } from "./accountDevice.ts";

const offer = { v: 1 as const, server_id: "0123456789abcdef0123456789abcdef", server_public_key: "pc-key", relay: "wss://relay.ovis.sh" };

async function keys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { private_key: pair.privateKey, public_spki: "account-spki" };
}

/** A device store holding `saved` for the PC, if any: what the page keeps of its own pairing. */
function storeWith(saved?: RelayDevice): RelayDeviceStore & { writes: number } {
  const store = {
    writes: 0,
    get: async () => saved,
    update: async (_id: string, change: (current: RelayDevice | undefined) => RelayDevice) => { store.writes += 1; return (saved = change(saved)); },
    list: async () => saved ? [saved] : [],
    remove: async () => { saved = undefined; },
  };
  return store;
}

function memorySuites(): PcSuites & { kept: Map<string, NonNullable<RelayDevice["suite"]>> } {
  const kept = new Map<string, NonNullable<RelayDevice["suite"]>>();
  return { kept, get: (id, key) => kept.get(`${id} ${key}`), set: (id, key, suite) => { kept.set(`${id} ${key}`, suite); } };
}

it("opens by the account's key with the PC's suite history from the saved pairing, keeps what the channel writes, and reads it again on the next open", async () => {
  const account = await keys();
  const pairing = { ...accountDevice(offer, await keys()), device_id: "paired-row", suite: { best: 2 } };
  const saved = storeWith(pairing);
  const suites = memorySuites();
  const first = withAccountDevice(saved, accountDevice(offer, account), suites);
  expect((await first.get(offer.server_id))?.suite).toEqual({ best: 2 });
  // the channel's admission keeps the best (DESIGN 2.3, Q13: it drops only once the notice was shown), then the drop
  await first.update(offer.server_id, (row) => row!);
  await first.update(offer.server_id, (row) => ({ ...row!, suite: { best: 1 } }));
  expect({ kept: suites.get(offer.server_id, offer.server_public_key), pairingWrites: saved.writes }).toEqual({ kept: { best: 1 }, pairingWrites: 0 });
  // reopened with no pairing here: the history the account's opens kept, never a blank one
  const again = withAccountDevice(storeWith(), accountDevice(offer, account), suites);
  expect((await again.get(offer.server_id))?.suite).toEqual({ best: 1 });
});

it("takes the stronger history of the two, and none of a pairing with another PC key", async () => {
  const account = await keys();
  const suites = memorySuites();
  suites.set(offer.server_id, offer.server_public_key, { best: 2 });
  const weaker = { ...accountDevice(offer, await keys()), device_id: "paired-row", suite: { best: 1 } };
  expect((await withAccountDevice(storeWith(weaker), accountDevice(offer, account), suites).get(offer.server_id))?.suite).toEqual({ best: 2 });
  const otherKey = { ...accountDevice({ ...offer, server_public_key: "another-key" }, await keys()), device_id: "paired-row", suite: { best: 2 } };
  expect((await withAccountDevice(storeWith(otherKey), accountDevice(offer, account), memorySuites()).get(offer.server_id))?.suite).toBeUndefined();
});
