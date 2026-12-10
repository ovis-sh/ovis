/**
 * The PCs a connection of this app found refusing for a changed security offer (DESIGN 2.3, the guard on 4012): one
 * record per PC, which every automatic opener reads before it acts and stands down on: a transport's retry and wake
 * timers, the sidebar's reconcile, fold and roster deadlines, account reads and newer checks, and the desktop window's
 * retry and probe loop. It is made the moment a relay refuses (the one direct try may still be under way) or an open
 * ends refused. Only a person's press (Try again, Check again) clears it, before that press opens the PC.
 */
import { SecurityOfferChangedError } from "./channel.ts";

const refused = new Map<string, SecurityOfferChangedError>();

/** `serverId` refused for a changed security offer: no automatic open of it from now on. */
export function refusePc(serverId: string, refusal: SecurityOfferChangedError): void {
  if (!refused.has(serverId)) refused.set(serverId, refusal);
}

/** The refusal recorded for `serverId`, if any: what an opener that stands down ends with. */
export function pcRefusal(serverId: string): SecurityOfferChangedError | undefined {
  return refused.get(serverId);
}

/** A person pressed Try again or Check again for `serverId`: openers may open it again. */
export function clearPcRefusal(serverId: string): void {
  refused.delete(serverId);
}
