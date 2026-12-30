/**
 * Whether this worker has stood still: a computer that is busy gives it no processor for a while, and one that sleeps has none. What was said to it
 * meanwhile comes all at once as it goes on, and nobody may want it any more by then.
 */

/** So often it notes that it runs. Where that was longer ago than this it has stood still, and so long after that something may come which was said before. */
const BEATS_MS = 1_000, STILL_MS = 5_000, DOUBTS_MS = 1_000;

export class Stalls {
  private last = 0;
  private until = 0;
  private beats: ReturnType<typeof setInterval> | undefined;

  /** By the clock, which goes on while the computer sleeps. Where somebody sets that, something is asked for once more, and that is all. */
  constructor(private readonly now: () => number = Date.now) {}

  /** It is looked at from now on, until it `ends`. */
  begins(): void {
    this.ends();
    this.last = this.now();
    this.until = 0;
    this.beats = setInterval(() => { this.looks(); }, BEATS_MS);
  }
  ends(): void {
    clearInterval(this.beats);
    this.beats = undefined;
  }

  private looks(): void {
    const now = this.now();
    if (now - this.last > STILL_MS) this.until = now + DOUBTS_MS;
    this.last = now;
  }

  /** Whether what has come now may have been said before it stood still. So may whatever comes soon after that, which would be done before it otherwise. */
  doubts(): boolean {
    if (this.beats === undefined) return false;
    this.looks();
    const is = this.last < this.until;
    if (is) this.until = this.last + DOUBTS_MS;
    return is;
  }
}
