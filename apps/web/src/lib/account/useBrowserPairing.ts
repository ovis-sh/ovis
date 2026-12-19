import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AccountStore } from "../../../../../packages/account/store.ts";
import { otherPcId, type OtherPcs } from "../relay/otherPcs.ts";
import { failureOf, type RelayFailure } from "../relay/shellState.ts";
import { pcRemoval, type PcRemoval } from "../relay/removedPcs.ts";
import { browserPairTarget, pairMatches, requestBrowserPair, samePairTarget, type BrowserPairTarget } from "./browserPairing.ts";
import type { ListedAccountPc } from "./useAccountPcs.ts";

type Attempt = { readonly scope: string; readonly target: BrowserPairTarget; readonly stop: AbortController };
type Progress = { readonly request: Attempt; readonly digits?: string; readonly failed?: RelayFailure };
export interface BrowserPairAction {
  readonly start: () => void;
  readonly cancel: () => void;
  readonly disabled: boolean;
  readonly failure: RelayFailure | undefined;
  readonly progress: "waiting" | "failed" | "digits" | undefined;
  readonly digits?: string | undefined;
}

const none = new Map<string, string>();

/** Only an explicit press can post an admission. Refresh, fold restoration and transport retries only use saved keys. */
export function useBrowserPairing(others: OtherPcs | null, store: AccountStore, account: string | undefined,
  signInId: string | undefined, directory: readonly ListedAccountPc[] | undefined, ownId: string | null, removals: readonly PcRemoval[]) {
  const scope = others && account && signInId && ownId ? JSON.stringify([account, signInId, ownId]) : null;
  const [saved, setSaved] = useState<{ scope: string; approved: ReadonlyMap<string, string> }>();
  const [progress, setProgress] = useState<Progress>();
  const active = useRef<Attempt | null>(null);
  const reads = useRef(0);
  const approved = scope && saved?.scope === scope ? saved.approved : none;
  const targetFor = (id: string) => {
    if (!scope || id === ownId || pcRemoval(removals, id, account)) return undefined;
    const pc = directory?.find(row => row.server_id === id);
    return pc && browserPairTarget(pc);
  };
  const cancel = useCallback(() => {
    active.current?.stop.abort();
    active.current = null;
    setProgress(undefined);
  }, []);
  useLayoutEffect(() => {
    const request = active.current;
    if (!request) return;
    const target = targetFor(request.target.offer.server_id);
    if (scope !== request.scope || !target || !samePairTarget(request.target, target)) cancel();
  });
  useLayoutEffect(() => {
    setProgress(undefined);
    return () => { active.current?.stop.abort(); active.current = null; };
  }, [scope]);
  useEffect(() => {
    const read = ++reads.current;
    if (!scope || !directory) { setSaved(undefined); return; }
    void store.get("browser_pairs").then(pairs => {
      if (reads.current !== read) return;
      const found = new Map<string, string>();
      if (pairs && pairs.account === account && pairs.sign_in_id === signInId) {
        for (const pc of directory) {
          const target = browserPairTarget(pc);
          if (target && pairMatches(pairs.devices[pc.server_id], target)) found.set(pc.server_id, target.addedAt);
        }
      }
      setSaved({ scope, approved: found });
    }, () => { if (reads.current === read) setSaved(undefined); });
    return () => { reads.current++; };
  }, [store, scope, directory, account, signInId]);
  const action = (id: string | undefined): BrowserPairAction | undefined => {
    if (!scope || !others || !account || !signInId || !id || saved?.scope !== scope) return undefined;
    const target = targetFor(id);
    if (!target || approved.get(id) === target.addedAt) return undefined;
    const shown = progress?.request.scope === scope && samePairTarget(progress.request.target, target) ? progress : undefined;
    return {
      disabled: Boolean(progress?.request.scope === scope && !progress.failed && !shown),
      failure: shown?.failed,
      progress: shown === undefined ? undefined : shown.failed ? "failed" : shown.digits ? "digits" : "waiting",
      digits: shown?.digits, cancel,
      start: () => {
        if (active.current) return;
        const request = { target, scope, stop: new AbortController() };
        active.current = request;
        setProgress({ request });
        void requestBrowserPair(target, { account, sign_in_id: signInId }, store, request.stop.signal, digits => {
          if (active.current === request) setProgress({ request, digits });
        }).then(() => {
          if (active.current !== request) return;
          active.current = null;
          reads.current++;
          setProgress(undefined);
          setSaved({ scope, approved: new Map(approved).set(id, target.addedAt) });
          others.setFolded(otherPcId(id), false);
        }, (error: unknown) => {
          if (active.current !== request) return;
          active.current = null;
          setProgress(current => ({ request, failed: failureOf(error, { code: false, paired: false,
            codeless: true, compared: current?.request === request && !!current.digits }) }));
        });
      },
    };
  };
  return { approved, action, cancel };
}
