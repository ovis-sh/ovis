import { handOverHeld } from "../herdr/channel.ts";
import { inputLedger, type InputLedger, screenWriter } from "./input-ledger.ts";
import { LEASE_MARGIN_MS, type LeaseClock, realClock, typingLeases, type TypingLeases } from "./typing-lease.ts";

/**
 * An admission's life, told to the screen, which counts it from when it asked (before this server admitted it), so the
 * screen's permission always runs out first, as a typing lease's does. Ample for handing a batch and hearing the core
 * have it on a local line; a screen that finds its answer older than this gives it back unused and asks again.
 */
export const SCREEN_WRITE_TTL_MS = 2_000;
/** Past an admission + TTL + margin, the screen's permission has surely run out: the write ends, its outcome unknown. */
export const SCREEN_WRITE_BOUND_MS = SCREEN_WRITE_TTL_MS + LEASE_MARGIN_MS;

/** How a screen's admitted write ended: its bytes handed (the core has them), never sent, or of unknown outcome. */
export type ScreenOutcome = "handed" | "unused" | "lost";

class ScreenWriteLost extends Error {}

interface Open {
  readonly screen: string;
  readonly core: string;
  end(outcome: ScreenOutcome): void;
  ended: Promise<unknown>;
}

/**
 * The writes of an Ovis TUI on this PC (apps/tui/core/write-gate.ts) at this PC's write gate. The TUI types into its own
 * hc channel, which this server never sees; so each of its batches is a hand-off whose owner holds the bytes until it
 * answers (channel.ts handOverHeld): admitted at the pane's gate (another connection's typing lease is revoked and
 * acked first), told to the ledger as the screen's before the TUI is told to go, and ended by the TUI's own word on its
 * ticket (`written`) or at SCREEN_WRITE_BOUND_MS, with its outcome unknown (Pass.unsure: no lease on the pane until a
 * fresh attach). A ticket is opaque, unique across this server's lifetimes, single use, and settles only the
 * admission of the screen and core it was given to.
 */
export class ScreenWrites {
  private readonly open = new Map<string, Open>();

  constructor(
    private readonly ledger: InputLedger = inputLedger,
    private readonly clock: Pick<LeaseClock, "after"> = realClock,
    private readonly leases: TypingLeases = typingLeases,
  ) {}

  /** Resolves with the write's ticket once it was admitted and told as begun: the screen may hand its bytes from then. */
  admit(paneId: string, screen: string, core: string): Promise<string> {
    return new Promise((admitted, refused) => {
      const ticket = crypto.randomUUID();
      const opened: Open = { screen, core, end: () => {}, ended: Promise.resolve() };
      const held = () => new Promise<void>((done, lost) => {
        const stop = this.clock.after(SCREEN_WRITE_BOUND_MS, () => {
          this.open.delete(ticket);
          lost(new ScreenWriteLost());
        });
        opened.end = (outcome) => {
          stop();
          this.open.delete(ticket);
          if (outcome === "lost") lost(new ScreenWriteLost());
          else done();
        };
        this.open.set(ticket, opened);
        admitted(ticket);
      });
      opened.ended = handOverHeld(this.ledger.handOff(paneId, screenWriter(screen)), held, (error) => error instanceof ScreenWriteLost)
        .catch((error: unknown) => { if (!(error instanceof ScreenWriteLost)) refused(error); });
    });
  }

  /**
   * How the write `ticket` of `screen` on `core` ended: true once it is over (the ledger told, the gate left), false for
   * a ticket that is not open (unknown, used, past its bound, or another screen's or core's).
   */
  async written(ticket: string, screen: string, core: string, outcome: ScreenOutcome): Promise<boolean> {
    const opened = this.open.get(ticket);
    if (opened === undefined || opened.screen !== screen || opened.core !== core) return false;
    opened.end(outcome);
    await opened.ended;
    return true;
  }

  /**
   * The screen typed into `paneId` without an admission, its answer never having come (the lead's call on #6527: keys
   * are never dropped): the pane's outcome is unknown until a fresh attach (TypingLeases.unknown). A server that never
   * hears this is the uncovered-writer residual (docs/terminal-input.md).
   */
  direct(paneId: string): void {
    this.leases.unknown(paneId);
  }
}

export const screenWrites = new ScreenWrites();
