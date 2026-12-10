/**
 * Signing in to a PC as the account's device (device table T34, T40; Track D's account-joined rows): the row is
 * accountDeviceId(server_id, sign-in key) on that PC, signed with the sign-in key and pinned to the PC's own key.
 * The key never moves: an account-joined row is not relinked, so the store refuses any change to it.
 */
import { accountDeviceId } from "../../../../../packages/crypto/account-records.ts";
import { suiteNotice } from "../../../../../packages/crypto/suite-record.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { RelayDevice, RelayDeviceStore } from "../relay/device.ts";

export function accountDevice(offer: RelayOffer, key: { readonly private_key: CryptoKey; readonly public_spki: string }): RelayDevice {
  return {
    server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay,
    ...(offer.name === undefined ? {} : { name: offer.name }),
    device_id: accountDeviceId(offer.server_id, key.public_spki), private_key: key.private_key, public_spki: key.public_spki, label: "Device",
  };
}

export class AccountRowImmutableError extends Error {
  constructor() {
    super("An account-joined row keeps its sign-in key");
    this.name = "AccountRowImmutableError";
  }
}

type SuiteHistory = NonNullable<RelayDevice["suite"]>;

/**
 * What this browser keeps of a PC's suites (`best` and the record, DESIGN 2.3) from opens by the account's key, by the PC's
 * id and relay key: a saved pairing keeps its own in its row, and an account-key row lives only as long as its open.
 */
export interface PcSuites {
  get(serverId: string, serverKey: string): SuiteHistory | undefined;
  set(serverId: string, serverKey: string, suite: SuiteHistory): void;
}

const PC_SUITES_KEY = "ovis:pc-suites";

function readPcSuites(): Record<string, { readonly key: string; readonly suite: SuiteHistory }> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(PC_SUITES_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, { key: string; suite: SuiteHistory }> : {};
  } catch { return {}; }
}

export const browserPcSuites: PcSuites = {
  get: (serverId, serverKey) => {
    const kept = readPcSuites()[serverId];
    return kept?.key === serverKey && typeof kept.suite?.best === "number" ? kept.suite : undefined;
  },
  set: (serverId, serverKey, suite) => {
    try { globalThis.localStorage?.setItem(PC_SUITES_KEY, JSON.stringify({ ...readPcSuites(), [serverId]: { key: serverKey, suite } })); }
    catch { /* no storage: the next open by the account's key starts this PC's history afresh */ }
  },
};

/**
 * `store`, with `device` answered for its PC: every other PC's saved pairing stays as it is. The channel's admission
 * update (relay hints, direct carriers) is kept; a change to the row's key or id is refused (T40). The row starts from
 * the PC's suite history, the stronger of the saved pairing's and the one kept from earlier account-key opens, and what
 * the channel writes of it is kept for the next one (`suites`), so the key that opens the PC never hides a downgrade.
 */
export function withAccountDevice(store: RelayDeviceStore, device: RelayDevice, suites: PcSuites = browserPcSuites): RelayDeviceStore {
  let current = device;
  const seeded = store.get(device.server_id).catch(() => undefined).then((saved) => {
    const paired = saved?.server_public_key === device.server_public_key ? saved.suite : undefined;
    const kept = suites.get(device.server_id, device.server_public_key);
    // the kept one unless it is weaker than the pairing's (suiteNotice names a suite weaker than a best)
    const history = kept !== undefined && suiteNotice(paired?.best, kept.best, true).notice === undefined ? kept : paired;
    if (history !== undefined) current = { ...current, suite: history };
  });
  return {
    get: async (serverId) => serverId === device.server_id ? (await seeded, current) : store.get(serverId),
    list: async () => [...(await store.list()).filter((saved) => saved.server_id !== device.server_id), current],
    remove: (serverId) => serverId === device.server_id ? Promise.resolve() : store.remove(serverId),
    update: async (serverId, change, source) => {
      if (serverId !== device.server_id) return store.update(serverId, change, source);
      await seeded;
      const next = change(current);
      if (next.public_spki !== device.public_spki || next.private_key !== device.private_key || next.device_id !== device.device_id || next.server_id !== device.server_id || next.server_public_key !== device.server_public_key) throw new AccountRowImmutableError();
      current = next;
      if (next.suite !== undefined) suites.set(device.server_id, device.server_public_key, next.suite);
      return next;
    },
  };
}
