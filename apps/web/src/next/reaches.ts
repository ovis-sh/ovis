import { indexedAccountStore } from "../../../../packages/account/store.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";

/** The sign-in to an account that is over here though nobody signed out: `id` is the name under which this device keeps that its notice was put away (components/SignInAgainNotice.tsx). */
export async function ended(): Promise<{ id: string; removed: boolean } | null> {
  if (await indexedAccountStore.get("session")) return null;
  const removed = await indexedAccountStore.get("removed_signin"), signIn = removed ?? await indexedAccountStore.get("ended_signin");
  if (!signIn) return null;
  const id = `ovis:desktop-sign-in-again:${signIn.account}:${signIn.sign_in_id}`;
  return localStorage.getItem(id) === null ? { id, removed: removed !== undefined } : null;
}

/** Whether this browser may reach a PC by itself: somebody is signed in here, or it was paired with one. */
export async function reachesAny(): Promise<boolean> {
  const [devices, session] = await Promise.all([indexedDeviceStore.list(), indexedAccountStore.get("session")]);
  return devices.length > 0 || session !== undefined;
}
