/**
 * What a `pty-data` frame says of the writes into its pane (the PC's input ledger, apps/host/terminal/input-ledger.ts).
 * `through` is the pane's write number when the frame's output was read. There are two stamps, and neither says that
 * only this connection wrote:
 *
 * - `{ through, foreign: true }`: a write by someone other than this connection was handed to the pane since the
 *   connection's previous frame. Known.
 * - `{ through, foreign: true, unknown: true }`: the PC can't tell. No other writer was recorded in the range, or the
 *   frame is a replay or a first paint (its screen holds writes from before this server ran, under another pane id, or
 *   by hc-direct writers), or the PC has no record of the pane.
 *
 * A client treats both as foreign and neither as proof that a write of its own reached the pane: that guarantee is the
 * typing lease's, at the write gate (#6327 step 2), not the stamp's.
 */
export type WriteStamp = { through: number; foreign: true; unknown?: true };

/** A frame's `writes`, or null when it is not a stamp: a frame without one says nothing of the pane's writes. */
export function parseWriteStamp(value: unknown): WriteStamp | null {
  if (typeof value !== "object" || value === null) return null;
  const { through, foreign, unknown } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(through) || (through as number) < 0 || foreign !== true) return null;
  if (unknown === undefined) return { through: through as number, foreign: true };
  return unknown === true ? { through: through as number, foreign: true, unknown: true } : null;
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
