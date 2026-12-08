import { PC_RECHECK_MS } from "./pcHub.ts";
import type { PcFinding } from "./pcStatus.ts";

export const CHECK_PCS = 8;
export const CHECK_AT_ONCE = 2;
const KEY = "ovis-pc-check-opened";
const CURSOR = "ovis-pc-check-cursor";
const storage = () => globalThis.window?.localStorage ?? globalThis.localStorage;

/** Only pacing metadata, never evidence that a PC answered. */
export function recentStarts(): [string, number][] {
  const starts: [string, number][] = [];
  const rows: unknown = JSON.parse(storage().getItem(KEY) ?? "[]");
  if (!Array.isArray(rows)) throw new Error("Invalid PC check budget");
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "number" || !Number.isFinite(row[1])) throw new Error("Invalid PC check start");
    if (row[1] > Date.now() - PC_RECHECK_MS) starts.push([row[0], row[1]]);
  }
  return starts;
}

export function sweepCursor(): number {
  const value = Number(storage().getItem(CURSOR));
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function advanceCursor(): void { storage().setItem(CURSOR, String(sweepCursor() + 1)); }

let waitingSlot = 0;

interface Start {
  readonly id: string;
  readonly rotate: boolean;
  readonly replacement: boolean;
  readonly live: () => boolean;
  readonly signal: AbortSignal;
  readonly direct?: () => Promise<PcFinding | undefined>;
  readonly relay: (dial: <T>(open: () => T) => T) => Promise<PcFinding>;
}

/** The slot lives exactly as long as this PC's check. A separate short lock serializes the read/charge/start across
 * both slots and all tabs. Neither a hidden drawer nor a pending directory read owns a slot. Navigation releases it.
 * Without shared storage or locks, skip the automatic check; the person's explicit Check again is unaffected. */
export async function budgetedProbe(start: Start): Promise<PcFinding | undefined> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return undefined;
  const run = async () => {
    if (start.signal.aborted || !start.live()) return;
    const direct = start.direct ? await start.direct() : undefined;
    if (direct) {
      if (start.rotate) await locks.request(KEY, advanceCursor);
      return direct;
    }
    const left = Promise.withResolvers<undefined>();
    const cancel = () => left.resolve(undefined);
    start.signal.addEventListener("abort", cancel);
    try {
      const running = await locks.request(KEY, async () => {
        if (start.signal.aborted || !start.live()) return;
        const starts = recentStarts();
        if (starts.length >= CHECK_PCS || (!start.replacement && starts.some(([id]) => id === start.id))) return;
        const opened = Promise.withResolvers<void>();
        let charged = false;
        const dial = <T>(open: () => T): T => {
          start.signal.throwIfAborted();
          if (charged) return open(); // a regional fallback is still the same PC check
          storage().setItem(KEY, JSON.stringify([...starts, [start.id, Date.now()]]));
          let socket: T;
          try { socket = open(); }
          catch (error) { storage().setItem(KEY, JSON.stringify(starts)); throw error; }
          charged = true;
          opened.resolve();
          if (start.rotate) advanceCursor();
          return socket;
        };
        const answer = start.relay(dial);
        // Keep accounting exclusive until the first socket, not until its handshake completes. No socket, no debit.
        await Promise.race([opened.promise, answer, left.promise]);
        return { answer };
      });
      return running && await Promise.race([running.answer, left.promise]);
    } finally { start.signal.removeEventListener("abort", cancel); }
  };
  for (let slot = 0; slot < CHECK_AT_ONCE; slot++) {
    const result = await locks.request(`${KEY}:${slot}`, { ifAvailable: true }, lock => lock ? run() : false as const);
    if (result !== false) return result;
  }
  // Both slots were busy. A page still in sight uses what remains as soon as a slot opens, not a minute later.
  return locks.request(`${KEY}:${waitingSlot++ % CHECK_AT_ONCE}`, { signal: start.signal }, run);
}
