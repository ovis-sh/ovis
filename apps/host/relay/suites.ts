/**
 * The Noise suites this PC accepts and the `seq` of the record that lists them: `stateDir/relay/suites.json`, as
 * `{ v: 1, seq, suites }`, written through the same private-state helper as the identity. `seq` never goes down for one
 * identity, and a reset of the identity deletes the file (service.ts resetIdentity). Unlike `identity.json`, a file that
 * cannot be read or written never stops the relay: it is replaced, and the record still goes.
 *
 * Suite 2 (hybrid X25519 + ML-KEM-768) is on by default. Its kill switch is `OVIS_RELAY_SUITE2=0` in the PC's
 * environment: the PC then accepts suite 1 alone, answers every offer classically and signs a record over [1]. It is
 * read once per connection, as the hello arrives (packages/mux/relay-e2ee.ts `suites`), and that one reading is used
 * for the selection and for the record.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signSuiteRecord } from "../../../packages/crypto/suite-record.ts";
import type { SuiteRecord } from "../../../packages/crypto/suite-record.ts";
import { importSecretKey } from "../../../packages/mux/relay-e2ee.ts";
import { writePrivateState } from "../platform/private-state.ts";
import type { RelayIdentity } from "./identity.ts";

/** Every suite this PC accepts, strongest first: NKhfs (2), then NK (1). */
export const PC_SUITES: readonly number[] = [2, 1];
const CLASSICAL_SUITES: readonly number[] = [1];

/** One reading of the suites this PC accepts now: PC_SUITES, or suite 1 alone while the kill switch is on. */
export function pcSuites(env: Readonly<Record<string, string | undefined>> = process.env): readonly number[] {
  return env["OVIS_RELAY_SUITE2"] === "0" ? CLASSICAL_SUITES : PC_SUITES;
}

export const suitesPath = (stateDir: string): string => join(stateDir, "relay", "suites.json");

function storedSuites(path: string): { readonly seq: number; readonly suites: readonly number[] } | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const { v, seq, suites } = value as Record<string, unknown>;
    if (v !== 1 || !Number.isSafeInteger(seq) || (seq as number) < 1 || !Array.isArray(suites) || !suites.every((suite) => Number.isSafeInteger(suite))) return;
    return { seq: seq as number, suites: suites as number[] };
  } catch { return; }
}

/**
 * The `seq` for a record of `suites` at `now` (ms): the stored one when the stored set is the same; `max(stored + 1, now)`
 * when it differs; `now` when there is no file or it cannot be read. A new `seq` is written back.
 */
export function suitesSeq(stateDir: string, suites: readonly number[], now: number): number {
  const path = suitesPath(stateDir);
  const stored = storedSuites(path);
  if (stored && stored.suites.join(",") === suites.join(",")) return stored.seq;
  const seq = stored ? Math.max(stored.seq + 1, now) : now;
  try { writePrivateState(path, { v: 1, seq, suites }); }
  catch (error) { console.warn(`[relay] the suite record's seq was not saved: ${error instanceof Error ? error.message : String(error)}`); }
  return seq;
}

/**
 * This PC's suite record over `suites`, the reading its connection took as the hello arrived, signed for one connection
 * whose HELLO offered the strip check.
 */
export function signedSuiteRecord(stateDir: string, identity: RelayIdentity, suites: readonly number[], now: () => number = Date.now): SuiteRecord {
  const secret = importSecretKey(identity.secret_key);
  try { return signSuiteRecord(secret, identity.server_id, suites, suitesSeq(stateDir, suites, now())); }
  finally { secret.fill(0); }
}
