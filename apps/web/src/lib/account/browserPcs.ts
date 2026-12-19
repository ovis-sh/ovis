import { useEffect, useLayoutEffect, useRef } from "react";
import { ACCOUNT_SIGN_OUT_EVENT } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, watchAccountWrites, type AccountStore } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { pcServerId, type Machine } from "../../../../../packages/protocol/machines.ts";
import { thisDeviceLabel } from "../phone.ts";
import { usePageVisible } from "../visibility.ts";
import { OtherPcs, otherPcServer, type OtherPcCandidate, type OtherPcsDeps } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { pcOpenability } from "../relay/pcOpenability.ts";
import { PC_RECHECK_MS } from "../relay/pcHub.ts";
import { pcRemoval, type PcRemoval } from "../relay/removedPcs.ts";
import type { openRelayTransport } from "../relay/transport.ts";
import { accountDevice, withAccountDevice } from "./accountDevice.ts";
import type { ListedAccountPc, usePageAccountCheck } from "./useAccountPcs.ts";

/** The browser or desktop window signs for itself using its registered sign-in key. */
export function browserPcOpen(store: AccountStore = indexedAccountStore, open?: typeof openRelayTransport): OtherPcsDeps["open"] {
  return async (serverId, signal, fatal, pc) => {
    const bound = pc.browser;
    if (!bound || pc.server_id !== serverId) throw new SignedOutError();
    const [{ indexedDeviceStore }, connect] = await Promise.all([
      import("../relay/device.ts"), open ?? import("../relay/transport.ts").then(module => module.openRelayTransport),
    ]);
    const [session, key] = await Promise.all([store.get("session"), store.get("signin_key")]);
    signal.throwIfAborted();
    if (session?.account !== bound.account || session.sign_in_id !== bound.signInId) throw new SignedOutError();
    if (key?.account !== bound.account || key.sign_in_id !== bound.signInId || key.no === null) throw new SignedOutError();
    const offer = { v: 1 as const, server_id: serverId, relay: pc.relay, server_public_key: bound.serverPublicKey, ...(pc.name ? { name: pc.name } : {}) };
    return connect(offer, {
      store: withAccountDevice(indexedDeviceStore, accountDevice(offer, key.key)),
      accountOpensAll: true,
      label: thisDeviceLabel(),
      signal,
      onFatal: fatal,
    });
  };
}

export function browserOtherPcs(): OtherPcs {
  return new OtherPcs({ ...pagePcDeps(), open: browserPcOpen() });
}

/** Keep a working server route (SSH or address PC). Skip this PC itself when its server_id is known. */
export function browserCandidates(
  directory: readonly ListedAccountPc[],
  machines: readonly Machine[],
  ownId: string,
  account: string,
  signInId: string,
  removals: readonly PcRemoval[],
): OtherPcCandidate[] {
  const listed = new Set(ownId ? [ownId] : []);
  for (const machine of machines) {
    const id = pcServerId(machine);
    if (id && otherPcServer(machine.id) === null && (machine.id === "local" || !machine.view_only)) listed.add(id);
  }
  return directory.flatMap((pc): OtherPcCandidate[] => {
    if (!pc.joined || listed.has(pc.server_id) || pcRemoval(removals, pc.server_id, account)) return [];
    const way = pcOpenability(pc, { keyed: true });
    if (!way.open) return [];
    listed.add(pc.server_id);
    return [{
      server_id: pc.server_id,
      name: pc.name,
      relay: way.target.relay,
      browser: { account, signInId, serverPublicKey: way.target.server_public_key },
    }];
  });
}

type AccountCheck = ReturnType<typeof usePageAccountCheck>["accountCheck"];

/**
 * Feeds verified directory candidates directly to `OtherPcs` whenever signed in with a registered
 * sign-in key. Works in both Electron desktop and regular browsers, even when this PC's own relay
 * is off or its `ownId` is not yet known.
 */
export function useBrowserTrees(
  others: OtherPcs | null,
  check: AccountCheck,
  machines: readonly Machine[],
  ownId: string | null,
  removals: readonly PcRemoval[],
  shown: boolean,
  refresh: () => void,
): void {
  const account = check?.account;
  const store = check?.source.store ?? indexedAccountStore;
  const signInId = check?.pcs.browserSignInId ?? undefined;
  const directory = check?.pcs.directory;
  useEffect(() => others ? watchAccountWrites() : undefined, [others]);
  // Clearing the rows changes the roster, which itself reruns the effect. An ended listing stays
  // ineligible until the account reader returns a fresh directory for the current sign-in.
  const endedDirectory = useRef<typeof directory>(undefined);
  useLayoutEffect(() => {
    if (others === null) return;
    others.setCandidates(directory && directory !== endedDirectory.current && account && signInId
      ? browserCandidates(directory, machines, ownId ?? "", account, signInId, removals) : []);
  }, [others, directory, machines, ownId, account, signInId, removals]);
  useLayoutEffect(() => {
    if (others === null) return;
    return () => others.setCandidates([]);
  }, [others]);
  useEffect(() => {
    if (!others || !signInId) return;
    let live = true;
    const ended = () => {
      endedDirectory.current = directory;
      others.setCandidates([]);
    };
    const checkSession = () => {
      void store.get("session").then(session => {
        if (live && (session?.account !== account || session?.sign_in_id !== signInId)) ended();
      }, () => { if (live) ended(); });
    };
    window.addEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
    window.addEventListener(ACCOUNT_SESSION_EVENT, checkSession);
    window.addEventListener("focus", checkSession);
    return () => {
      live = false;
      window.removeEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, checkSession);
      window.removeEventListener("focus", checkSession);
    };
  }, [others, store, account, signInId, directory]);
  // usePageAccountCheck refreshes immediately on return. Restart the poll from that read.
  const visible = usePageVisible();
  useEffect(() => {
    if (!others || !shown || !visible || !account) return;
    const timer = setInterval(refresh, PC_RECHECK_MS);
    return () => clearInterval(timer);
  }, [others, shown, visible, account, refresh]);
}
