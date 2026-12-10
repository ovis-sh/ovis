/**
 * The PCs a connection of this app found refusing for a changed security offer (DESIGN 2.3, the guard on 4012): one
 * record per PC, which every automatic opener reads before it acts and stands down on: a transport's retry and wake
 * timers, the sidebar's reconcile, fold and roster deadlines, account reads and newer checks, and the desktop window's
 * retry and probe loop. It is made the moment a relay refuses (the one direct try may still be under way) or an open
 * ends refused. Only a person's press (Try again, Check again) clears it, before that press opens the PC.
 * A direct address whose own admission refused is recorded apart (refuseRoute): no reconnect or upgrade probe goes
 * there again, and a relay or another address that admits is kept, until the same press.
 */
import { SecurityOfferChangedError } from "./channel.ts";

const refused = new Map<string, SecurityOfferChangedError>();
const refusedRoutes = new Map<string, Set<string>>();

/** `serverId` refused for a changed security offer: no automatic open of it from now on. */
export function refusePc(serverId: string, refusal: SecurityOfferChangedError): void {
  if (!refused.has(serverId)) refused.set(serverId, refusal);
}

/** The refusal recorded for `serverId`, if any: what an opener that stands down ends with. */
export function pcRefusal(serverId: string): SecurityOfferChangedError | undefined {
  return refused.get(serverId);
}

/** The direct address `route` of `serverId` refused for a changed security offer: nothing tries it again by itself. */
export function refuseRoute(serverId: string, route: string): void {
  let routes = refusedRoutes.get(serverId);
  if (!routes) refusedRoutes.set(serverId, routes = new Set());
  routes.add(route);
}

/** Whether `route` of `serverId` refused for a changed security offer (refuseRoute). */
export function routeRefused(serverId: string, route: string): boolean {
  return refusedRoutes.get(serverId)?.has(route) === true;
}

/** A person pressed Try again or Check again for `serverId`: openers may open it again, on every route. */
export function clearPcRefusal(serverId: string): void {
  refused.delete(serverId);
  refusedRoutes.delete(serverId);
}
