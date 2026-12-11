import { agentPrompt, agentStart, paneSendKeys, paneSendText } from "../herdr/client.ts";
import type { HandOff } from "../herdr/channel.ts";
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

/** Writes each pane keeps: a stamp whose range reaches past them is unknown. */
export const WRITES_KEPT = 256;
/** Panes kept: the one written to longest ago is forgotten past it. */
export const PANES_KEPT = 1024;

interface PaneWrites {
  /** the pane's newest number */
  seq: number;
  /** the newest number no longer kept */
  floor: number;
  writes: { seq: number; writer: Writer }[];
  /** hand-overs whose owner may still hold their bytes (HandOff.begin) */
  open: Set<{ writer: Writer }>;
  /** a read of the pane's output took `seq` since it was given */
  marked: boolean;
}

const own = (writer: Writer, connection: string): boolean => writer.kind === "typing" && writer.connection === connection;

/**
 * Every write into every pane, numbered per pane in the order its bytes reached the pane's owner (hc, herdr, the PTY
 * host), and the number a read of the pane's output saw. A pane forgotten past PANES_KEPT numbers on from above every
 * number a forgotten pane had, so a viewer's watermark never runs ahead of the pane's numbers.
 */
export class InputLedger {
  private forgotten = 0;
  private readonly panes = new Map<string, PaneWrites>();

  private pane(paneId: string): PaneWrites {
    const pane = this.panes.get(paneId) ?? { seq: this.forgotten, floor: this.forgotten, writes: [], open: new Set(), marked: false };
    this.panes.delete(paneId);
    this.panes.set(paneId, pane);
    if (this.panes.size > PANES_KEPT) {
      // the pane written to longest ago with no hand-over held: a held one's end still numbers it
      for (const [oldest, gone] of this.panes) {
        if (gone.open.size > 0) continue;
        this.panes.delete(oldest);
        this.forgotten = Math.max(this.forgotten, gone.seq);
        break;
      }
    }
    return pane;
  }

  private number(pane: PaneWrites, writer: Writer): number {
    pane.writes.push({ seq: ++pane.seq, writer });
    pane.marked = false;
    if (pane.writes.length > WRITES_KEPT) pane.floor = pane.writes.shift()!.seq;
    return pane.seq;
  }

  /** Bytes `writer` handed to the pane's owner whole, now. */
  record(paneId: string, writer: Writer): void {
    this.number(this.pane(paneId), writer);
  }

  /**
   * Bytes `writer` handed to an owner that may still hold them: every read of the pane's output until the returned
   * function ends the hand-over sees a write of `writer` after its previous one, and the first read after it does too.
   */
  begin(paneId: string, writer: Writer): () => void {
    const pane = this.pane(paneId);
    const held = { writer };
    pane.open.add(held);
    this.number(pane, writer);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const now = this.pane(paneId);
      now.open.delete(held);
      this.number(now, writer);
    };
  }

  /**
   * The pane's number at a read of its output, taken where the bytes are read: output read now came after every write
   * numbered up to it. A read while a hand-over is held gets a number of its own past the previous read's, for each
   * writer that may still be typing.
   */
  mark(paneId: string): number {
    const pane = this.panes.get(paneId);
    if (pane === undefined) return this.forgotten;
    if (pane.marked && pane.open.size > 0) for (const writer of new Set([...pane.open].map((held) => held.writer))) this.number(pane, writer);
    pane.marked = true;
    return pane.seq;
  }

  /**
   * What `connection` is told of the writes into `paneId` that came after number `after` (its previous frame's) and up
   * to `through` (the read the frame's output came from). A range reaching past the writes kept is unknown.
   */
  stamp(paneId: string, after: number, through: number, connection: string): WriteStamp {
    const pane = this.panes.get(paneId);
    if (after < (pane?.floor ?? this.forgotten)) return { through, foreign: true, unknown: true };
    const foreign = pane?.writes.some((write) => write.seq > after && write.seq <= through && !own(write.writer, connection)) ?? false;
    return { through, foreign };
  }

  /**
   * A replay's stamp, at the pane's number now: unknown, whatever this ledger holds. The screen it draws begins with
   * hc's paint of all the terminal ever showed, written also before this server ran (a bridge restarted under a
   * surviving terminal) or under another pane id (a pane moved), and by writers no ledger here sees (hc attach, the
   * Ovis TUI).
   */
  replay(paneId: string): WriteStamp {
    return { through: this.mark(paneId), foreign: true, unknown: true };
  }

  /** A write into `paneId` by `writer`, told to this ledger where its bytes reach the pane's owner. */
  handOff(paneId: string, writer: Writer): LedgerHandOff {
    return { paneId, writer, now: () => this.record(paneId, writer), begin: () => this.begin(paneId, writer) };
  }
}

export const inputLedger = new InputLedger();

/** A HandOff that names its pane and writer (InputLedger.handOff). */
export interface LedgerHandOff extends HandOff {
  readonly paneId: string;
  readonly writer: Writer;
}

export interface SendOptions { guard?: () => boolean; confirm?: () => Promise<boolean>; automatic?: boolean }

export function sendText(writer: Writer, paneId: string, text: string, options: SendOptions = {}): Promise<void> {
  return paneSendText(paneId, text, undefined, options.guard, options.confirm, options.automatic, inputLedger.handOff(paneId, writer));
}

export function sendKeys(writer: Writer, paneId: string, keys: string[], options: SendOptions = {}): Promise<void> {
  return paneSendKeys(paneId, keys, undefined, options.guard, options.confirm, options.automatic, inputLedger.handOff(paneId, writer));
}

export function promptAgent(writer: Writer, paneId: string, text: string, guard?: () => boolean): Promise<void> {
  return agentPrompt(paneId, text, undefined, guard, inputLedger.handOff(paneId, writer));
}

/** herdr's agent.start, whose launch line is typed into the pane's shell (on herdr-core by the adapter's own typing). */
export function startAgent(writer: Writer, options: Parameters<typeof agentStart>[0], socketPath?: string): ReturnType<typeof agentStart> {
  return agentStart(options, socketPath, inputLedger.handOff(options.paneId, writer));
}
