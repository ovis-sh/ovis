import type { AccountProvider, AccountStore } from "../account/store.ts";
import type { RelayOffer } from "../../../shared/relay-offer.ts";
import { offerDigest, type SheetJoin } from "./shellState.ts";
import { setShellRoute, shellRoute } from "./shellRoute.ts";

/** One transition, scoped to the exact offer. Never persist the code, the offer itself or sign-in tokens. */
export interface PairingHandoff {
  readonly digest: string;
  readonly sent: number;
  readonly sheet?: SheetJoin;
  readonly confirmed?: true;
  readonly typed?: true;
  readonly codeTyped?: true;
  readonly back?: { readonly at: number; readonly refused: string | null; readonly provider: AccountProvider | null };
}

const HANDOFF_MS = 60_000;

export async function prepareHandoff(store: AccountStore, offer: RelayOffer, data: Omit<PairingHandoff, "digest" | "sent">): Promise<string> {
  const id = crypto.randomUUID(), sent = Date.now();
  const handoff = { ...data, digest: offerDigest(offer), sent };
  await store.update("pairing_handoffs", (current) => ({
    ...Object.fromEntries(Object.entries(current ?? {}).filter(([, row]) => row.sent <= sent && sent - row.sent <= HANDOFF_MS)),
    [id]: handoff,
  }));
  return id;
}

/** Consume even a mismatched/expired offer. A copied link, another tab, or Back cannot replay a press. */
export async function takeHandoff(store: AccountStore, offer: RelayOffer | null): Promise<PairingHandoff | undefined> {
  const id = shellRoute().handoff;
  if (!id) return undefined;
  setShellRoute({ handoff: undefined });
  let found: PairingHandoff | undefined;
  await store.update("pairing_handoffs", (current) => {
    if (!current?.[id]) return current;
    const { [id]: row, ...remaining } = current;
    found = row;
    return remaining;
  });
  if (!found || offer === null || found.digest !== offerDigest(offer)) return undefined;
  if (Date.now() < found.sent || Date.now() - found.sent > HANDOFF_MS) {
    return found.back ? { ...found, back: { ...found.back, at: 0 } } : undefined;
  }
  return found;
}

/** A pairing whose shell may reload before it opens the app keeps the identity its confirm named.
 * No token crosses a reload. If the account was cleared in between, the surviving route still
 * restricts that entry to the device key; it never silently switches it to the new sign-in.
 */
export async function keepPairingSubject(store: AccountStore, serverId: string, signIn: string | null): Promise<void> {
  const previous = shellRoute().subject;
  const id = previous?.serverId === serverId && previous.id ? previous.id : crypto.randomUUID();
  setShellRoute({ subject: { id, serverId } });
  await store.update("pairing_subjects", (all) => ({ ...Object.fromEntries(Object.entries(all ?? {}).slice(-63)), [id]: { server_id: serverId, sign_in_id: signIn } }));
}

export function endPairingSubject(store: AccountStore, serverId: string): void {
  const ref = shellRoute().subject;
  if (ref?.serverId !== serverId) return;
  setShellRoute({ subject: undefined });
  void store.update("pairing_subjects", (all) => {
    if (!all?.[ref.id]) return all;
    const { [ref.id]: _done, ...others } = all;
    return others;
  }).catch(() => undefined);
}
