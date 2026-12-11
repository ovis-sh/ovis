/**
 * What a `pty-data` frame says of the writes into its pane (the PC's input ledger, apps/host/terminal/input-ledger.ts):
 * `through`, the pane's write number when the frame's output was read, and `foreign`, whether any write since the
 * connection's previous frame was not that connection's own typing. `unknown: true` (always with `foreign: true`): the
 * PC cannot name every writer of that output, as for any replay (its screen holds writes from before this server ran,
 * under another pane id, or by hc-direct writers) and for a range past the writes it keeps. A client treats it as
 * foreign and as no proof that any write of its own reached the pane.
 */
export type WriteStamp = { through: number; foreign: boolean; unknown?: never } | { through: number; foreign: true; unknown: true };

/** A frame's `writes`, or null when it is not a stamp: a frame without one says nothing of the pane's writes. */
export function parseWriteStamp(value: unknown): WriteStamp | null {
  if (typeof value !== "object" || value === null) return null;
  const { through, foreign, unknown } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(through) || (through as number) < 0 || typeof foreign !== "boolean") return null;
  if (unknown === undefined) return { through: through as number, foreign };
  return unknown === true && foreign ? { through: through as number, foreign: true, unknown: true } : null;
}

/**
 * Whether a features or snapshot frame, told through `forwarders` forwarding PCs (MachineRelay), proves the ledger
 * reaches this browser: the PC lists `input-ledger`, and each forwarder marked its hop in `input_ledger_hops`, which it
 * does only when it keeps the ledger's stamps itself and the PC behind it lists the feature. A forwarder from before
 * the ledger passes the PC's list on unmarked, so a path through one reads as unsupported.
 */
export function inputLedgerReaches(frame: { features?: readonly string[]; input_ledger_hops?: number }, forwarders: number): boolean {
  return (frame.features?.includes("input-ledger") ?? false) && (frame.input_ledger_hops ?? 0) === forwarders;
}
