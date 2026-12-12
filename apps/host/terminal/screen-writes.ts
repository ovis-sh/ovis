import { handOverHeld } from "../herdr/channel.ts";
import { inputLedger, type InputLedger, screenWriter } from "./input-ledger.ts";
import { type LeaseClock, realClock } from "./typing-lease.ts";

/** How long a TUI has, once admitted, to say its bytes went: past it the write's outcome is unknown (Pass.unsure). */
export const SCREEN_WRITE_MS = 5_000;

class ScreenWriteLost extends Error {}

/**
 * The writes of an Ovis TUI on this PC (apps/tui/core/write-gate.ts) at this PC's write gate. The TUI types into its own
 * hc channel, which this server never sees; so each of its writes is a hand-off whose owner holds the bytes until it
 * answers (channel.ts handOverHeld): admitted at the pane's gate (another connection's typing lease is revoked and
 * acked first), told to the ledger as begun before the TUI is told to go, and ended when the TUI says its bytes went
 * (`written`), or after SCREEN_WRITE_MS with its outcome unknown.
 */
export class ScreenWrites {
  private next = 0;
  private readonly open = new Map<string, { end: () => void; ended: Promise<unknown> }>();

  constructor(private readonly ledger: InputLedger = inputLedger, private readonly clock: Pick<LeaseClock, "after"> = realClock) {}

  /** Resolves with the write's ticket once it was admitted and told as begun: the TUI may hand its bytes from then. */
  admit(paneId: string, screen: string): Promise<string> {
    return new Promise((admitted, refused) => {
      const opened: { end: () => void; ended: Promise<unknown> } = { end: () => {}, ended: Promise.resolve() };
      const held = () => new Promise<void>((done, lost) => {
        const ticket = `${++this.next}`;
        const stop = this.clock.after(SCREEN_WRITE_MS, () => {
          this.open.delete(ticket);
          lost(new ScreenWriteLost());
        });
        opened.end = () => {
          stop();
          this.open.delete(ticket);
          done();
        };
        this.open.set(ticket, opened);
        admitted(ticket);
      });
      opened.ended = handOverHeld(this.ledger.handOff(paneId, screenWriter(screen)), held, (error) => error instanceof ScreenWriteLost)
        .catch((error: unknown) => { if (!(error instanceof ScreenWriteLost)) refused(error); });
    });
  }

  /**
   * The TUI handed the bytes of `ticket` (or never will): true once the write ended (the ledger told, the gate left),
   * false for a ticket that is not open (unknown, or past its bound).
   */
  async written(ticket: string): Promise<boolean> {
    const opened = this.open.get(ticket);
    if (opened === undefined) return false;
    opened.end();
    await opened.ended;
    return true;
  }
}

export const screenWrites = new ScreenWrites();
