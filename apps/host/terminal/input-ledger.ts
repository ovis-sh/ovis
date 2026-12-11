import { agentPrompt, paneSendKeys, paneSendText } from "../herdr/client.ts";
import type { WriteStamp } from "../../../packages/protocol/input-ledger.ts";

/** The server's own writers, none of them a browser's typing. */
export type OvisSource = "composer" | "pending" | "card" | "http" | "agent";

/**
 * Who hands bytes to a pane: a browser connection's own typing and its terminal's replies, or the server for one of its
 * sources, with the connection that asked for it when there is one (a composer send from X is X's, but no typing X saw).
 */
export type Writer =
  | { readonly kind: "typing"; readonly connection: string }
  | { readonly kind: "ovis"; readonly source: OvisSource; readonly origin?: string };

export const typingOf = (connection: string): Writer => ({ kind: "typing", connection });
export const ovisWriter = (source: OvisSource, origin?: string): Writer => origin === undefined ? { kind: "ovis", source } : { kind: "ovis", source, origin };

/** Writes each pane keeps: a stamp whose range reaches past them reads as foreign. */
export const WRITES_KEPT = 256;
const PANES_KEPT = 1024;

interface PaneWrites { floor: number; writes: { seq: number; writer: Writer }[] }

/**
 * Every write into every pane, numbered in the order it was handed to the pane's owner (herdr, hc, the PTY host). One
 * number runs across panes, so a pane forgotten past PANES_KEPT never numbers a write again from 1; `floor` is the
 * newest number no longer kept, for that pane or (a pane not kept) for any.
 */
export class InputLedger {
  private seq = 0;
  private floor = 0;
  private readonly panes = new Map<string, PaneWrites>();

  record(paneId: string, writer: Writer): void {
    const pane = this.panes.get(paneId) ?? { floor: this.floor, writes: [] };
    this.panes.delete(paneId);
    this.panes.set(paneId, pane);
    pane.writes.push({ seq: ++this.seq, writer });
    if (pane.writes.length > WRITES_KEPT) pane.floor = pane.writes.shift()!.seq;
    if (this.panes.size > PANES_KEPT) {
      const [oldest, forgotten] = this.panes.entries().next().value!;
      this.panes.delete(oldest);
      this.floor = Math.max(this.floor, forgotten.writes.at(-1)!.seq);
    }
  }

  get through(): number {
    return this.seq;
  }

  /** The writes into `paneId` after number `after` (0 for a replay) and up to now, as `connection` is told them. */
  stamp(paneId: string, after: number, connection: string): WriteStamp {
    const pane = this.panes.get(paneId);
    const foreign = after < (pane?.floor ?? this.floor)
      || (pane?.writes.some((write) => write.seq > after && !(write.writer.kind === "typing" && write.writer.connection === connection)) ?? false);
    return { through: this.seq, foreign };
  }
}

export const inputLedger = new InputLedger();

export interface SendOptions { guard?: () => boolean; confirm?: () => Promise<boolean>; automatic?: boolean }

/**
 * herdr asks the guard right before it writes the request, and again before each further part of one it writes in
 * parts: the first yes is the hand-over, recorded once.
 */
function recordingGuard(paneId: string, writer: Writer, guard: (() => boolean) | undefined): () => boolean {
  let recorded = false;
  return () => {
    if (guard && !guard()) return false;
    if (!recorded) { recorded = true; inputLedger.record(paneId, writer); }
    return true;
  };
}

/** herdr's own trailing arguments are passed only when given: a call reads as it did before the ledger. */
const plain = (options: SendOptions): boolean => options.confirm === undefined && options.automatic === undefined;

export function sendText(writer: Writer, paneId: string, text: string, options: SendOptions = {}): Promise<void> {
  const guard = recordingGuard(paneId, writer, options.guard);
  return plain(options) ? paneSendText(paneId, text, undefined, guard) : paneSendText(paneId, text, undefined, guard, options.confirm, options.automatic);
}

export function sendKeys(writer: Writer, paneId: string, keys: string[], options: SendOptions = {}): Promise<void> {
  const guard = recordingGuard(paneId, writer, options.guard);
  return plain(options) ? paneSendKeys(paneId, keys, undefined, guard) : paneSendKeys(paneId, keys, undefined, guard, options.confirm, options.automatic);
}

export function promptAgent(writer: Writer, paneId: string, text: string, guard?: () => boolean): Promise<void> {
  return agentPrompt(paneId, text, undefined, recordingGuard(paneId, writer, guard));
}
