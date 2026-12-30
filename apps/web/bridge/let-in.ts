import { forgetPairing, takePendingKey } from "./lib/account/first.ts";
import type { ShellDeviceStore } from "./lib/relay/device.ts";
import type { PhonePc, PhonePcs } from "./pcs.ts";
import { until } from "./shown.ts";

/** So many times a pairing that was refused leads to another try: with the key that a change of keys left behind, with one that another page has made, and without any. */
const PAIRINGS = 3;

/** What became of it: the PC, which is there or says itself why not, or in a word why there is none to ask. */
export type Came = { readonly pc: PhonePc; readonly isIn: boolean } | "unknown" | "removed" | "not_in";

/**
 * Opens a PC with whatever this device holds for it: the key of its sign-in, or a pairing. The PC alone says whom it lets in,
 * and what it said of one key holds for no other: a pairing that it has ended goes, and then the account is asked for it.
 */
export async function letIn(id: string, pcs: Pick<PhonePcs, "find" | "look">, signal: AbortSignal, devices?: Pick<ShellDeviceStore, "update" | "removeRow">): Promise<Came> {
  for (let turns = 0, hasEnded = false; ;) {
    const pc = await until(pcs.find(id, true), signal);
    if (!pc) return hasEnded ? "removed" : "unknown";
    pc.again();
    if (await until(pc.connected(), signal)) return { pc, isIn: true };
    const { why, candidate: { saved, name } } = pc;
    if (why !== "revoked" || pc.blocked) return { pc, isIn: false };
    // it was the pairing that was refused, also where the account lists the PC and its key was tried first
    if (!saved || turns++ >= PAIRINGS) return "not_in";
    // where that is another one by now, as another page has paired anew, that one is tried
    if (!await takePendingKey(id, saved, devices) && await forgetPairing(id, saved, name, devices)) hasEnded = true;
    await pcs.look();
  }
}
