/** What somebody changes of the account from here, each for the one sign-in it was shown for: devices, PCs, and the PC of this page. */
import { importPublicKey } from "../../../../packages/mux/relay-e2ee.ts";
import { newRecordId, signSafetyRecord } from "../../../../packages/crypto/account-records.ts";
import { ownPcProof } from "../../../../packages/account/pcProof.ts";
import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import type { AccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError, NEW_PC_MS } from "../../../../packages/account/service-wire.ts";
import type { AccountSession, SignInKey } from "../../../../packages/account/store.ts";
import type { AccountOs } from "../../../../packages/protocol/account-asker.ts";
import { tailedName } from "../pcNames.ts";

/** Whether `key` is this very sign-in's, confirmed, and what the account's list has as this device: only such a one signs a removal. */
export const signsHere = (key: SignInKey | undefined, session: AccountSession, rows: readonly RegisteredDevice[]): key is SignInKey & { readonly no: number } =>
  key !== undefined && key.no !== null && key.account === session.account && key.sign_in_id === session.sign_in_id && rows.some((row) => row.current && row.no === key.no && row.key === key.key.public_spki);

/** Every PC of the account drops the device at its next read. One that is gone already counts as removed. */
export async function blockAccountDevice(service: AccountService, account: string, row: Pick<RegisteredDevice, "key" | "no">, key: SignInKey): Promise<void> {
  if (key.no === null) throw new TypeError("This sign-in's key is not confirmed");
  const record = await signSafetyRecord({ v: 1, kind: "block", account, target: row.key, target_no: row.no,
    signer: key.key.public_spki, signer_no: key.no, signed_at: new Date().toISOString(), nonce: newRecordId() }, key.key.private_key);
  try { await service.removeRegisteredDevice(record); }
  catch (error) { if (!(error instanceof AccountServiceError && error.status === 409 && error.code === "target_removed")) throw error; }
}

/** `waits`: this sign-in was made with a code, so another device of the account has to say yes. */
export type Added = "done" | "waits" | "relay_off" | "refused";
interface Relay { readonly phase?: string; readonly server_id?: string | null; readonly public_key?: string | null; readonly relay?: string; readonly name?: string | null }

/**
 * Brings the PC that serves this page into the account, with one press in its own window: it is listed by its relay key and its
 * own proof, admitted by the service, and then takes the service's word itself (docs/account.md, "Adding a PC").
 */
export async function addPc(service: AccountService, session: AccountSession, os: AccountOs | null, ask: (path: string, body?: object) => Promise<Response>): Promise<Added> {
  const relay = await (await ask("/api/relay")).json() as Relay;
  if (relay.phase === "off") return "relay_off";
  const { server_id: id, public_key: key, relay: way } = relay;
  if (!id || !key || !way) return "refused";
  const all = await service.listAllPcs(), listed = all.find((pc) => pc.server_id === id), others = new Set(all.filter((pc) => pc.server_id !== id && !pc.unconfirmed).map(({ label }) => label.toLowerCase()));
  const fresh = listed && !listed.completed_at && Date.now() - Date.parse(listed.invited_at ?? listed.added_at) < NEW_PC_MS;
  if (!fresh) {
    // a request that ran out is made again in its place; a service from before that has to be told to forget it
    const again = listed && !listed.completed_at ? await service.refreshPc(id, listed.listing_id ?? undefined) : null;
    if (again === "changed") return "refused";
    if (again === "legacy") await service.deletePc(id);
    if (again !== "refreshed") {
      const name = (relay.name || id.slice(0, 8)).slice(0, 48), label = others.has(name.toLowerCase()) ? tailedName(name.slice(0, 41), id.slice(0, 4)) : name;
      const proof = await ownPcProof(id, async (path) => { const answer = await ask(path, {}); if (!answer.ok) throw new Error(`${path}: ${answer.status}`); return answer.json(); });
      await service.putPc(id, { label, public_key: Array.from(importPublicKey(key), (byte) => byte.toString(16).padStart(2, "0")).join(""), relay: way, ...os && { os }, ...proof }, undefined, undefined, { prove: true });
    }
  }
  const { account, provider } = session;
  // the PC takes the word of this account's service alone
  if (!(await ask("/api/account/relay-account", { account, provider })).ok) return "refused";
  try { await service.admitPc(id); }
  catch (error) { if (error instanceof AccountServiceError && error.code === "own_sign_in_required") return "waits"; throw error; }
  return (await ask("/api/account/one-press", { account })).ok ? "done" : "refused";
}
