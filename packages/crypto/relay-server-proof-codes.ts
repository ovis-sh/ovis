/** What the relay says of a PC's server proof (relay-server-proof.ts), apart so that apps/relay/core.ts loads no crypto. */
export const SERVER_PROOF_CLOSE = 4401;
export const SERVER_PROOF_MS = 10_000;
export const SERVER_PROOF_REQUIRED = "server proof v1 required; update Ovis on the PC";
/** The only 4401 reasons that refuse the PC's key itself; a PC stops retrying on these and on no other 4401. */
export const SERVER_KEY_MISMATCH = "server key does not match server_id";
export const SERVER_KEY_INVALID = "invalid server key";
export const PERMANENT_SERVER_PROOF_REFUSALS: readonly string[] = [SERVER_KEY_MISMATCH, SERVER_KEY_INVALID];
