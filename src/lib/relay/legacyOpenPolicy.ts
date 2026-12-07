import { readSeenPcs } from "../account/seenPcs.ts";
import type { AccountStore } from "../account/store.ts";
import { keepPairingSubject } from "./pairingHandoff.ts";
import { setShellRoute } from "./shellRoute.ts";

/** Copy only restrictions from older builds, never a claim of consent or a credential. */
export async function readNewWindows(store: AccountStore): Promise<Readonly<Record<string, number>>> {
  const old: Record<string, number> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i), id = key?.match(/^ovis-new-pc:([0-9a-f]{32})$/)?.[1];
    if (key && id) {
      const until = Number((localStorage.getItem(key) ?? "").split(":")[0]);
      old[id] = until > 0 && Number.isFinite(until) ? until : Infinity;
    }
  }
  if (!Object.keys(old).length) return await store.get("new_windows") ?? {};
  let result: Readonly<Record<string, number>> = {};
  // A still-open old tab can write another hold after the upgrade. Record the imported value,
  // not a global migration flag: a later directory release must not resurrect that same hold.
  await store.updateMany(["window_imports", "new_windows"], (current) => {
    const merged = { ...current.new_windows }, imported = { ...current.window_imports };
    for (const [id, until] of Object.entries(old)) {
      if (imported[id] === until) continue;
      merged[id] = Math.max(until, merged[id] ?? -Infinity);
      imported[id] = until;
    }
    result = merged;
    return { window_imports: imported, new_windows: merged };
  });
  return result;
}

export async function migratePageRestriction(store: AccountStore, pc: string): Promise<void> {
  let own: boolean, raw: string | null;
  try {
    if (sessionStorage.getItem("ovis-launch-join") === pc) {
      setShellRoute({ join: pc });
      sessionStorage.removeItem("ovis-launch-join");
    }
    own = sessionStorage.getItem("ovis-device-only-pc") === pc;
    raw = sessionStorage.getItem("ovis-confirmed-sign-in");
  } catch { return; }
  let named = false;
  if (raw !== null) {
    try { named = JSON.parse(raw)?.server_id === pc; } catch { named = true; }
  }
  if (own || named) {
    await keepPairingSubject(store, pc, null);
    if (own) sessionStorage.removeItem("ovis-device-only-pc");
    if (named) sessionStorage.removeItem("ovis-confirmed-sign-in");
  }
}

/** Import history only as a restriction on a bare refusal; it cannot authorize an open. */
export async function importAdmissions(store: AccountStore): Promise<void> {
  if (await store.get("admissions_imported")) return;
  const old: Record<string, string[]> = {};
  const prefix = "ovis:seen-pcs:";
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const account = key.slice(prefix.length);
    old[account] = Object.entries(readSeenPcs(account).pcs).filter(([, row]) => row.since !== undefined).map(([endpoint]) => endpoint);
  }
  await store.updateMany(["admitted_pcs", "admissions_imported"], (current) => {
    if (current.admissions_imported) return current;
    const admitted = { ...current.admitted_pcs };
    for (const [account, peers] of Object.entries(old)) admitted[account] = [...new Set([...(admitted[account] ?? []), ...peers])];
    return { admitted_pcs: admitted, admissions_imported: true };
  });
}
