import { indexedAccountStore } from "../../../../packages/account/store.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";

/** Whether this browser may reach a PC by itself: somebody is signed in here, or it was paired with one. */
export async function reachesAny(): Promise<boolean> {
  const [devices, session] = await Promise.all([indexedDeviceStore.list(), indexedAccountStore.get("session")]);
  return devices.length > 0 || session !== undefined;
}
