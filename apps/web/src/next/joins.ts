import { indexedAccountService } from "../../../../packages/account/service.ts";
import type { Way } from "../../../../next/client/way.ts";
import { pcNoticeClosed, unconfirmedPcNoticeKey } from "../lib/account/newPcNotice.ts";

/** What today's screens have a card for (components/UnconfirmedPcNotices.tsx), without those that were put away there or here. */
export const joins: NonNullable<Way["joins"]> = async () => {
  const session = await indexedAccountService.session();
  if (!session) return [];
  const service = indexedAccountService.forSignIn(session);
  // one that signed in with a code may add nothing, and is not asked
  const waiting = await service.ownSignIn() ? await service.listUnconfirmedPcs() : [];
  return waiting.flatMap((pc) => { const id = unconfirmedPcNoticeKey(session.account, pc); return pcNoticeClosed(id) ? [] : [{ id, name: pc.label }]; });
};
