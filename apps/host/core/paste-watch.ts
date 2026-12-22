/**
 * How long the hidden rows of a paste are vouched for. A send takes about 0.15 s from the paste to its Enter, so a slow PC
 * has room, while a person at another client has hardly the time to see the paste, change a hidden row and come back to its end.
 */
export const PASTE_VOUCHED_MS = 2_000;

/** How long nobody has typed into a terminal when hc says so (0.1.23, `paneQuiet`; held to it by herdr-core/live.test.ts), in any client, Ovis's paste included. */
export const HC_QUIET_MS = 3_000;
/**
 * How late hc may say so, counted from the look at the empty box, for the paste to pass as the last thing typed. The paste
 * goes some 20 ms after that look, more on a slow PC. A person who changes a hidden row has to see the paste, go to that row
 * and come back to the end: each key begins hc's quiet time again, and the last one makes it later than this.
 */
export const PASTE_LANDS_MS = 500;

/**
 * Whether a paste into a box read as empty can be taken for unchanged where only its end is on screen (#6966): nothing else
 * went into the pane through this host since that read, and the read is at most PASTE_VOUCHED_MS old.
 *
 * `handOffs` counts what this host handed to the pane (InputLedger.inputMark): every write of Ovis, whoever asked for it,
 * and not a terminal's own replies. Keys typed in another client of the pane (herdr's own window, `hc attach`, a second
 * Ovis) are not in it: neither runtime tells of them, and a row changed out of sight leaves the same screen. Only the time
 * limit covers those, and hc's quiet time where Ovis waits for it (the Ctrl+Enter that steers a working Claude): that wait
 * outlasts the limit, but how long it took says whether anybody typed after the paste, in whichever client (`quiet`).
 */
export class PasteWatch {
  private readonly handOffs: () => number;
  private readonly now: () => number;
  private before = NaN;
  private since = NaN;
  private relied = false;

  constructor(handOffs: () => number, now: () => number = () => Date.now()) {
    this.handOffs = handOffs;
    this.now = now;
  }

  /** Right before the last look at the empty box, which may be taken again until the paste goes. */
  start(): void {
    this.before = this.handOffs();
    this.since = this.now();
  }

  /**
   * Right after hc said that nobody has typed for HC_QUIET_MS. When it began with the paste, nobody has touched the box up
   * to now and the time starts again here. Said later, somebody typed after the paste; said sooner, hc did not wait as it
   * does today: the time then runs on from the paste, and is over.
   */
  quiet(): void {
    const late = this.now() - this.since - HC_QUIET_MS;
    if (late >= 0 && late <= PASTE_LANDS_MS) this.since = this.now();
  }

  /** At the look before the Enter, when hidden rows rest on it. */
  vouches(): boolean {
    this.relied = true;
    return this.untouched();
  }

  /** In the Enter's own guard, as a key can come after that look. */
  stillVouches(): boolean {
    return !this.relied || this.untouched();
  }

  private untouched(): boolean {
    return this.handOffs() === this.before + 1 && this.now() - this.since <= PASTE_VOUCHED_MS;
  }
}
