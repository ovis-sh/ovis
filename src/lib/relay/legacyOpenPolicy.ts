import type { AccountStore } from "../account/store.ts";
import { keepPairingSubject } from "./pairingHandoff.ts";
import { setShellRoute } from "./shellRoute.ts";

/** Copy only restrictions from older builds, never a claim of consent or a credential. */
export async function readNewWindows(store: AccountStore): Promise<Readonly<Record<string, number>>> {
  const saved = await store.get("new_windows");
  if (saved !== undefined) return saved;
  const old: Record<string, number> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const id = key?.match(/^ovis-new-pc:([0-9a-f]{32})$/)?.[1];
    if (id && key) {
      const until = Number.parseInt(localStorage.getItem(key) ?? "", 10);
      old[id] = Number.isFinite(until) ? until : Infinity;
    }
  }
  if (Object.keys(old).length === 0) return old;
  let result: Readonly<Record<string, number>> = old;
  await store.update("new_windows", (current) => result = current ?? old);
  return result;
}

export async function migratePageRestriction(store: AccountStore, pc: string): Promise<void> {
  let memory: Storage;
  try { memory = sessionStorage; }
  catch { setShellRoute({ join: pc, requestJoin: undefined, subject: { id: "", serverId: pc } }); return; }
  if (memory.getItem("ovis-launch-join") === pc) {
    setShellRoute({ join: pc, requestJoin: undefined });
    memory.removeItem("ovis-launch-join");
  }
  const own = memory.getItem("ovis-device-only-pc") === pc;
  const raw = memory.getItem("ovis-confirmed-sign-in");
  let named = false;
  if (raw !== null) {
    try { named = JSON.parse(raw)?.server_id === pc; } catch { named = true; }
  }
  if (own || named) {
    await keepPairingSubject(store, pc, null);
    if (own) memory.removeItem("ovis-device-only-pc");
    if (named) memory.removeItem("ovis-confirmed-sign-in");
  }
}
