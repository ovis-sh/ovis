/** Local Revoke persistence (`account-tombstones.json`) and crash recovery for pending removals (`account-tombstones.pending.json`). */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseAccountDevicesFile } from "../../../packages/protocol/account-snapshot.ts";
import { isAccountKeyEncoding, isIsoTime } from "../../../packages/crypto/account-records.ts";
import { pairedAfterRemoval, parseTombstones, readDeviceRegistry, type AccountTombstone } from "../services/access/device-registry.ts";
import { isJsonObject } from "../platform/http.ts";
import { privateStateRefusal, writePrivateState } from "../platform/private-state.ts";
import { realStateDirectory } from "../platform/state-folder.ts";

/** The id of a local Revoke, the same whether it is made here or read back from a tombstone (P13). */
export function localRevokeId(key: string, account: string, at: string): string {
  return createHash("sha256").update(`${key}\n${account}\n${at}`).digest("hex").slice(0, 32);
}

function regular(dir: string, name: string): boolean {
  if (!realStateDirectory(dir)) throw new Error(`Not a real state directory: ${dir}`);
  const entry = lstatSync(join(dir, name), { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isFile()) throw new Error(`Not a regular state file: ${name}`);
  return true;
}

function saved(dir: string, name: string): unknown {
  const path = join(dir, name);
  if (!regular(dir, name)) return undefined;
  const unsafe = privateStateRefusal(path, process.platform, process.getuid?.(), false);
  if (unsafe !== null) throw new Error(unsafe);
  const text = readFileSync(path, "utf8");
  try { return JSON.parse(text); }
  catch (error) { throw new SyntaxError(`Invalid JSON in ${name}`, { cause: error }); }
}

function tombs(doc: unknown, name = "account-tombstones.json"): AccountTombstone[] {
  if (doc === undefined) return [];
  const rows = parseTombstones(doc);
  if (rows === null || rows.some(row => row.record_id === "local" && !isAccountKeyEncoding(row.key))) throw new Error(`Cannot read this PC's local Revokes: cannot read ${name}`);
  return rows;
}

function restored(doc: unknown): Set<string> {
  if (!isJsonObject(doc) || doc.restored === undefined) return new Set();
  if (!Array.isArray(doc.restored) || !doc.restored.every(id => typeof id === "string" && /^[0-9a-f]{32}$/.test(id))) throw new Error("Cannot read the PC's re-pairing history");
  return new Set(doc.restored);
}

const stamp = (row: AccountTombstone) => localRevokeId(row.key, row.account, row.removed_at);

/** Forget only the exact Revokes that a re-pair on this PC observed, not a new Revoke in its sibling. */
export function saveLocalRevokes(dir: string, rows: readonly AccountTombstone[], repaired?: string): void {
  const prev = saved(dir, "account-tombstones.json");
  const ended = restored(prev);
  if (repaired !== undefined) for (const row of tombs(prev)) if (row.key === repaired && row.record_id === "local") ended.add(stamp(row));
  writePrivateState(join(dir, "account-tombstones.json"), { v: 2, tombstones: rows, restored: [...ended] });
}

/**
 * Validates `account-tombstones.json` / `account-tombstones.pending.json` permissions & integrity at startup,
 * and finishes any interrupted removal recorded in `account-tombstones.pending.json` before `DeviceStore` opens.
 */
export function reconcilePendingRevokes(dir: string): string | null {
  try {
    if (!realStateDirectory(dir)) throw new Error(`Not a real state directory: ${dir}`);
    if (!existsSync(join(dir, "account-tombstones.json")) && !existsSync(join(dir, "account-tombstones.pending.json"))) return null;
    const canonical = saved(dir, "account-tombstones.json");
    const pending = saved(dir, "account-tombstones.pending.json");
    const canonicalRows = tombs(canonical);
    const ended = restored(canonical);
    if (isJsonObject(canonical) && canonical.v === 2 && pending === undefined
      && canonicalRows.every(row => row.record_id === "local" && isIsoTime(row.removed_at))) {
      return null;
    }
    const pendingRows = tombs(pending, "account-tombstones.pending.json");
    const projected = [...canonicalRows, ...pendingRows];
    const local = new Map<string, AccountTombstone>();
    const removed = new Map<string, Set<string>>();
    const remove = (account: string, key: string) => { const keys = removed.get(account) ?? new Set<string>(); keys.add(key); removed.set(account, keys); };
    for (const item of projected) {
      if (item.record_id === "local") {
        if (!ended.has(localRevokeId(item.key, item.account, item.removed_at))) local.set(item.key, isIsoTime(item.removed_at) ? item : { ...item, removed_at: new Date().toISOString() });
      } else {
        remove(item.account, item.key);
      }
    }
    regular(dir, "devices.json");
    const registry = readDeviceRegistry(join(dir, "devices.json"), false);
    if (registry.kind === "ok") {
      const devices = registry.devices.filter(row => {
        const key = row.relay_public_key;
        if (!key) return true;
        if (local.has(key)) return false;
        if (!row.account || !removed.get(row.account)?.has(key)) return true;
        const entries = projected.filter(entry => entry.account === row.account && entry.key === key && entry.record_id !== "local");
        return entries.length > 0 && entries.every(entry => entry.records?.length && entry.records.every(record =>
          isJsonObject(record) && record.kind === "remove" && record.key === key && record.account === row.account
          && typeof record.issued_at === "string" && pairedAfterRemoval(row, record.issued_at)));
      });
      if (devices.length !== registry.devices.length) writePrivateState(join(dir, "devices.json"), {
        gate_closed_at: registry.gateClosedAt ?? registry.devices[0]?.created_at ?? new Date().toISOString(), devices,
        ...(registry.placeholder ? { placeholder: true } : {}),
      });
    }
    const cache = saved(dir, "account-devices.json");
    if (cache !== undefined) {
      const file = parseAccountDevicesFile(cache);
      const devices = file.devices.filter(row => row.state === "live" && !local.has(row.key)
        && !(file.account && removed.get(file.account)?.has(row.key)));
      const awaiting = file.devices.some(row => row.state !== "live");
      // An incomplete Revoke all still needs the original identifiers.
      if (existsSync(join(dir, "revoke-all.json"))) {
        // A signed remove is written before the cache replacement. A later Revoke all did not include that detached key.
        const prior = new Set(pendingRows.filter(row => row.record_id !== "local" && row.account === file.account).map(row => row.key));
        if (file.devices.some(row => prior.has(row.key))) writePrivateState(join(dir, "account-devices.json"), { ...file, v: 1,
          devices: file.devices.filter(row => !prior.has(row.key)) });
      } else if (file.v === 1 || awaiting || devices.length !== file.devices.length) {
        writePrivateState(join(dir, "account-devices.json"), { ...file, v: 1,
          devices: file.devices.filter(row => !local.has(row.key) && !(file.account && removed.get(file.account)?.has(row.key))) });
      } else {
        writePrivateState(join(dir, "account-devices.json"), { ...file, v: 2,
          devices: devices.map(({ state: _s, hold_until: _h, approval: _a, ...row }) => row) });
      }
    }
    writePrivateState(join(dir, "account-tombstones.json"), { v: 2, tombstones: [...local.values()], restored: [...ended] });
    if (pending !== undefined) rmSync(join(dir, "account-tombstones.pending.json"), { force: true });
    return null;
  } catch (error) {
    return `Local Revoke recovery in ${dir} did not finish: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** This is independent of devices.json: even a damaged sibling registry must not mask a sound local Revoke. */
export function mergeLocalRevokes(active: string, sibling: string): string | null {
  try {
    const mine = saved(active, "account-tombstones.json"), other = saved(sibling, "account-tombstones.json");
    const ended = new Set([...restored(mine), ...restored(other)]);
    const rows = new Map<string, AccountTombstone>();
    for (const row of [...tombs(mine), ...tombs(other)]) {
      if (row.record_id !== "local") continue;
      const id = stamp(row);
      if (!ended.has(id)) rows.set(id, row);
    }
    if (rows.size || ended.size) writePrivateState(join(active, "account-tombstones.json"), { v: 2, tombstones: [...rows.values()], restored: [...ended] });
    return null;
  } catch (error) { return `Cannot merge local Revokes: ${error instanceof Error ? error.message : String(error)}`; }
}
