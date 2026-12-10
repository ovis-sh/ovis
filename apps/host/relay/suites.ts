/**
 * The Noise suites this PC accepts and the `seq` of the record that lists them: `stateDir/relay/suites.json`, as
 * `{ v: 1, seq, suites }`, written through the same private-state helper as the identity. `seq` never goes down for one
 * identity, and a reset of the identity deletes the file (service.ts resetIdentity). Unlike `identity.json`, a file that
 * cannot be read or written never stops the relay: it is replaced, and the record still goes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signSuiteRecord } from "../../../packages/crypto/suite-record.ts";
import type { SuiteRecord } from "../../../packages/crypto/suite-record.ts";
import { importSecretKey } from "../../../packages/mux/relay-e2ee.ts";
import { writePrivateState } from "../platform/private-state.ts";
import type { RelayIdentity } from "./identity.ts";

/** Every suite this PC accepts, strongest first: NK (1). */
export const PC_SUITES: readonly number[] = [1];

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

/** This PC's suite record, signed for one connection whose HELLO offered the strip check. */
export function signedSuiteRecord(stateDir: string, identity: RelayIdentity, now: () => number = Date.now): SuiteRecord {
  const secret = importSecretKey(identity.secret_key);
  try { return signSuiteRecord(secret, identity.server_id, PC_SUITES, suitesSeq(stateDir, PC_SUITES, now())); }
  finally { secret.fill(0); }
}
