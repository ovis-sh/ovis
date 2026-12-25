/**
 * Another PC's own Ovis that this one reaches from any network (apps/host/routes/tunnel.ts), added with the code that PC
 * shows. It is kept among the PCs added by their address, under one that leads nowhere: an older Ovis reads that list too,
 * and does not start over a PC that it cannot place.
 */
import type { PcCode } from "../../../../next/server/pc-code.ts";
import type { AddressPcFailure } from "../../../../packages/protocol/machines.ts";

export interface PcWays {
  /** Where the PC `id` is asked, whether the way to it stands or not. Undefined where there is none, or not yet. */
  door(id: string): string | undefined;
  /** Gets in at the PC of this code under `label`, which is reached as `id` then; or why not. */
  join(id: string, code: PcCode, label: string): Promise<AddressPcFailure | null>;
  leave(id: string): void;
}

const NOWHERE = ".tunnel.invalid";
export const wayAddress = (id: string): string => `https://${id}${NOWHERE}`;
export const isWay = (address: string): boolean => new URL(address).hostname.endsWith(NOWHERE);
