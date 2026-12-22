/** A window comes back to its place by itself at most this often: longer than a round of five windows, each back after 1 to 3 s. */
export const COME_BACK_MS = 120_000;

/**
 * This window's place at the PC. A PC keeps four sessions for one device, every window of a browser is the same device, and a
 * fifth takes the place of the oldest. Were that one to come back at once, and the next one after it, they would push each other
 * out for ever. So a window in the background waits until it is shown. A window on screen comes back by itself once, as it
 * may find the place of one in the background; pushed out again, every place is taken by a window on screen, and it waits
 * for a press.
 */
export class PcPlace {
  private cameBackAt = -Infinity;
  private until: "shown" | "press" | undefined;

  get waitsFor(): "shown" | "press" | undefined { return this.until; }

  /** Another window took the place. Whether this one may come back by itself. */
  lost(hidden: boolean, now: number): boolean {
    if (!hidden && now - this.cameBackAt >= COME_BACK_MS) {
      this.cameBackAt = now;
      return true;
    }
    this.until = hidden ? "shown" : "press";
    return false;
  }

  /** The window went to the background: showing it again is asking for it, as a press is. */
  hid(): void { if (this.until !== undefined) this.until = "shown"; }

  /** The person asked for this window: it takes a place, and may come back once. */
  asked(): void {
    this.cameBackAt = -Infinity;
    this.until = undefined;
  }
}
