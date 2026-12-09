import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import { pcLinks, pcLinksDeviceKey } from "../../shared/pc-links.ts";
import { machineStatusDot } from "../components/machineStatusDot.ts";
import type { RegisteredDevice } from "./account/registeredDevices.ts";
import { pcWay, type PcWay } from "./pcWay.ts";
import type { PcLinksRead } from "./relay/pcLinksCache.ts";
import { isRemoteRosterPc } from "./relay/pcSession.ts";
import { otherPcServer } from "./relay/otherPcs.ts";
import { rowOnline, type PcRow } from "./relay/pcRow.ts";

export interface OrbitLink {
  readonly kind?: "account";
  readonly server_id: string;
  readonly name: string | null;
  readonly row: PcRow;
}

export type HostRoute = PcWay | "direct";
export function hostRoutes(machine: Machine): HostRoute[] {
  if (machine.state !== "connected" || otherPcServer(machine.id) !== null) return [];
  const way = pcWay(machine);
  if (way !== null) return [way === "address" ? "ssh" : way];
  return machine.route === "direct" ? ["direct"] : [];
}

export const orbitDeviceConnected = (device: PairedDevice) => device.connection !== undefined || device.current;

/**
 * Identity is independent of how this host reaches it. Keep registrations for edges and actual list-row targets. On an
 * account's map (`accountDevices`) this PC's own SSH and address PCs and code-paired browsers are its satellites, read
 * from its roster as its server answers pc-links (`own`), as every other PC's are from its answer (`read`).
 */
export function orbitInventory(machines: readonly Machine[], devices: readonly PairedDevice[], links: readonly OrbitLink[], accountDevices?: readonly RegisteredDevice[], read?: PcLinksRead) {
  const local = machines.find(m => m.kind === "local");
  const signedIn = accountDevices !== undefined;
  const accounts = new Set(links.filter(l => signedIn && l.kind === "account").map(l => l.server_id));
  const registrations = new Map<string, Machine[]>();
  const remotes = machines.filter(machine => {
    if (!isRemoteRosterPc(machine)) return false;
    const id = machine.relay?.server_id ?? machine.server_id;
    if (signedIn && id !== undefined && id === local?.server_id) return false;
    if (!id || !accounts.has(id)) return !signedIn || (machine.kind !== "ssh" && machine.kind !== "address");
    registrations.set(id, [...(registrations.get(id) ?? []), machine]);
    return false;
  });
  const pcs = links.filter(l => accountDevices === undefined || (l.server_id !== local?.server_id && (!accounts.has(l.server_id) || l.kind === "account")));
  const keys = new Set(accountDevices?.map(d => d.key));
  const viewerKey = accountDevices?.find(d => d.current)?.key;
  const pairs = new Map<string, PairedDevice>();
  const paired = devices.filter(d => {
    // A code-paired row has no account key. Only the current caller can identify itself on both lists.
    const key = d.account_device_key ?? (!d.through_account && d.current ? viewerKey : undefined);
    if (key === undefined || !keys.has(key)) return true;
    if (!pairs.has(key) || d.connection) pairs.set(key, d);
    return false;
  });
  // a code-paired row the viewer matched to its own account device is that device's node, never a browser of this PC too
  const own = signedIn ? pcLinks(machines, devices.filter(d => d.through_account || paired.includes(d))) : null;
  // an account device is on while any PC that is on has it connected now, as that PC answers: never from a kept answer
  const connected = new Set([...read?.connectedDevices ?? [], ...own?.devices.filter(d => d.connected).map(d => d.account_device_key) ?? []]);
  const registered = (accountDevices ?? []).map(row => ({ row, paired: pairs.get(row.key), on: row.current || connected.has(pcLinksDeviceKey(row.key)) }));
  return { local, remotes, pcs, registrations, paired: signedIn ? paired.filter(d => d.through_account) : paired, registered, signedIn, own };
}

export interface OrbitCounts { readonly connected: number; readonly total: number; readonly devices?: number; readonly devicesOn?: number }

export function orbitCounts(inventory: ReturnType<typeof orbitInventory>, rowOf: (m: Machine) => PcRow): OrbitCounts {
  const { remotes, pcs, paired, registered, signedIn } = inventory;
  const devices = paired.length + registered.length;
  const on = remotes.filter(m => signedIn ? machineStatusDot(m, rowOf(m)) === "ready" : rowOnline(rowOf(m))).length + pcs.filter(pc => rowOnline(pc.row)).length;
  const total = remotes.length + pcs.length + devices;
  const devicesOn = paired.filter(orbitDeviceConnected).length;
  return signedIn ? { connected: on, total, devices, devicesOn: devicesOn + registered.filter(d => d.on).length } : { connected: on + devicesOn, total };
}
