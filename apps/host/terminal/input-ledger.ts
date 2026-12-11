import { agentPrompt, agentStart, paneSendKeys, paneSendText } from "../herdr/client.ts";
import type { HandOff, HandOutcome } from "../herdr/channel.ts";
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
/** Panes kept: the one written to longest ago with no hand-over held is forgotten past it. */
export const PANES_KEPT = 1024;
/** Forgotten panes whose last number is kept, so one written again numbers on above it. */
const RETIRED_KEPT = 8 * PANES_KEPT;

/**
 * A read of a pane's output: the pane's number when it was read, and whether that read can be evidence (`clean`): the
 * pane has a ledger entry, no hand-over of anyone's is open, and no outcome is lost (a hand-over's, or the attach line's).
 */
export interface ReadMark { readonly seq: number; readonly clean: boolean }

/**
 * One frame made of several reads (a batch, a merge, a split character): clean only when each read was and the pane's
 * ledger did not change between them. null: output no PTY read gave (the bridge's own), which adds nothing.
 */
export function joinReads(a: ReadMark | null, b: ReadMark | null): ReadMark | null {
  if (a === null) return b;
  if (b === null) return a;
  return { seq: Math.max(a.seq, b.seq), clean: a.clean && b.clean && a.seq === b.seq };
}

/** A read whose output cannot be evidence however clean the ledger was: a first or recovery paint, a mirror's moved screen. */
export const uncertain = (read: ReadMark): ReadMark => ({ seq: read.seq, clean: false });

/** A write's state: handed whole; a hand-over still open; one its owner answered; one whose outcome is lost. */
type State = "handed" | "open" | HandOutcome;

interface PaneWrites {
  /** the pane's newest number */
  seq: number;
  /** the newest number no longer kept */
  floor: number;
  writes: { seq: number; writer: Writer; state: State }[];
  /** hand-overs open now */
  open: number;
  /** the number at which a hand-over's outcome was lost, until a hand-over begun after it is answered; null: none */
  lostAt: number | null;
  /** the line the pane's attach wrote on went (lose), until a fresh attach (recover) */
  lineLost: boolean;
}

const own = (writer: Writer, connection: string): boolean => writer.kind === "typing" && writer.connection === connection;

/**
 * Every write into every pane, numbered per pane in the order its bytes reached the pane's owner (hc, herdr, the PTY
 * host), each with its outcome, and the reads of the pane's output. Every stamp goes through `evidence`.
 */
export class InputLedger {
  private readonly panes = new Map<string, PaneWrites>();
  /** the last number of each forgotten pane, oldest first */
  private readonly retired = new Map<string, number>();
  /** the highest number of a forgotten pane no longer in `retired` */
  private retiredFloor = 0;

  private pane(paneId: string): PaneWrites {
    let pane = this.panes.get(paneId);
    if (pane === undefined) {
      const start = this.retired.get(paneId) ?? this.retiredFloor;
      this.retired.delete(paneId);
      pane = { seq: start, floor: start, writes: [], open: 0, lostAt: null, lineLost: false };
    }
    this.panes.delete(paneId);
    this.panes.set(paneId, pane);
    if (this.panes.size > PANES_KEPT) this.forgetOne(paneId);
    return pane;
  }

  /** Forgets the pane written to longest ago, never `keep` (the one being written) nor one with a hand-over open. */
  private forgetOne(keep: string): void {
    for (const [id, gone] of this.panes) {
      if (id === keep || gone.open > 0) continue;
      this.panes.delete(id);
      this.retired.set(id, gone.seq);
      if (this.retired.size > RETIRED_KEPT) {
        const [oldest, last] = this.retired.entries().next().value!;
        this.retired.delete(oldest);
        this.retiredFloor = Math.max(this.retiredFloor, last);
      }
      return;
    }
  }

  private number(pane: PaneWrites, writer: Writer, state: State): { seq: number; writer: Writer; state: State } {
    const write = { seq: ++pane.seq, writer, state };
    pane.writes.push(write);
    if (pane.writes.length > WRITES_KEPT) pane.floor = pane.writes.shift()!.seq;
    return write;
  }

  /** Bytes `writer` handed to the pane's owner whole, now. */
  record(paneId: string, writer: Writer): void {
    this.number(this.pane(paneId), writer, "handed");
  }

  /**
   * Bytes `writer` handed to an owner that may still hold them: the pane's reads are no evidence until the returned
   * function tells the outcome. Answered, it is numbered again, so output read after it counts it; a hand-over begun
   * after a loss and answered ends that loss. Lost, the pane stays unknown until it recovers.
   */
  begin(paneId: string, writer: Writer): (outcome: HandOutcome) => void {
    const pane = this.pane(paneId);
    const opened = this.number(pane, writer, "open");
    pane.open += 1;
    let ended = false;
    return (outcome) => {
      if (ended) return;
      ended = true;
      const now = this.pane(paneId);
      now.open -= 1;
      opened.state = outcome;
      const end = this.number(now, writer, outcome);
      if (outcome === "lost") now.lostAt = end.seq;
      else if (now.lostAt !== null && opened.seq > now.lostAt) now.lostAt = null;
    };
  }

  /** Bytes `writer` may or may not have handed over (a write cut short): the pane is unknown until it recovers. */
  lost(paneId: string, writer: Writer): void {
    const pane = this.pane(paneId);
    pane.lostAt = this.number(pane, writer, "lost").seq;
  }

  /** The line the pane's attach wrote on went: each write handed to it whole may not have gone in, so each is lost. */
  lose(paneId: string): void {
    const pane = this.panes.get(paneId);
    if (pane === undefined) return;
    for (const write of pane.writes) if (write.state === "handed") write.state = "lost";
    pane.lineLost = true;
  }

  /**
   * A fresh attach: a lost line no longer holds the pane's reads (the ranges of its writes stay unknown). A lost
   * hand-over does: hc may still type what it held, so only an answered hand-over begun after it ends that.
   */
  recover(paneId: string): void {
    const pane = this.panes.get(paneId);
    if (pane) pane.lineLost = false;
  }

  /** The pane at a read of its output, taken where the bytes are read (ReadMark). */
  read(paneId: string): ReadMark {
    const pane = this.panes.get(paneId);
    if (pane === undefined) return { seq: this.retired.get(paneId) ?? this.retiredFloor, clean: false };
    return { seq: pane.seq, clean: pane.open === 0 && pane.lostAt === null && !pane.lineLost };
  }

  /**
   * The one rule every stamp goes through: a frame is `foreign: false` only on positive evidence, and anything uncertain
   * is unknown. Evidence needs all of: (a) the frame's bytes were read in one interval the pane's ledger did not change
   * across (joinReads); (b) no hand-over, own or foreign, was open at any point of it; (c) every write in the range has a
   * known outcome, and none was lost since the pane last recovered; (d) the pane has a ledger entry in this process and
   * the range is inside the writes kept, and the frame is no replay or paint; (e) it came from a PTY read (the bridge's
   * own output carries no stamp, and a snapshot whose ledger moved under it is uncertain).
   */
  private evidence(pane: PaneWrites | undefined, after: number, read: ReadMark | "replay"): pane is PaneWrites {
    if (read === "replay" || !read.clean || pane === undefined) return false;
    if (after < pane.floor || after > read.seq) return false;
    return pane.writes.every((write) => write.seq <= after || write.seq > read.seq || write.state === "handed" || write.state === "answered");
  }

  /** What `connection` is told of the writes into `paneId` after number `after` (its previous frame's), as of `read`. */
  stamp(paneId: string, after: number, read: ReadMark | "replay", connection: string): WriteStamp {
    const pane = this.panes.get(paneId);
    const through = Math.max(after, read === "replay" ? this.read(paneId).seq : read.seq);
    if (!this.evidence(pane, after, read)) return { through, foreign: true, unknown: true };
    const seq = (read as ReadMark).seq;
    return { through, foreign: pane.writes.some((write) => write.seq > after && write.seq <= seq && !own(write.writer, connection)) };
  }

  /** A write into `paneId` by `writer`, told to this ledger where its bytes reach the pane's owner. */
  handOff(paneId: string, writer: Writer): LedgerHandOff {
    return { paneId, writer, now: () => this.record(paneId, writer), begin: () => this.begin(paneId, writer), lost: () => this.lost(paneId, writer) };
  }
}

export const inputLedger = new InputLedger();

/** A HandOff that names its pane and writer (InputLedger.handOff). */
export interface LedgerHandOff extends HandOff {
  readonly paneId: string;
  readonly writer: Writer;
}

export interface SendOptions { guard?: (() => boolean) | undefined; confirm?: (() => Promise<boolean>) | undefined; automatic?: boolean | undefined }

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
