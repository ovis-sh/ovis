/**
 * One look at Claude's screen before a write. `redrawing`: it was read in the middle of a redraw and says neither yes
 * nor no. `refused` is an answer: a card, a dialog, a person's words, another conversation.
 */
export type ClaudeInputLook = "ready" | "redrawing" | "refused";

/** How long one send waits in all for Claude to finish drawing, its paste and its Enter together. */
export const REDRAW_WAIT_MS = 1_000;
/** Between two looks. Real redraws were over 39 and 74 ms after the look that met them. */
export const REDRAW_POLL_MS = 40;

const pause = (ms: number): Promise<void> => Bun.sleep(ms);
const EMPTY_BOX = "❯";
const compact = (box: string): string => box.replace(/\s+/gu, "");

/**
 * One send's wait for Claude to finish drawing, and what the input box showed meanwhile. herdr-core asks a write's
 * check up to three times, and all of a send's checks draw on the same second.
 */
export class ClaudeRedraw {
  /** An earlier look of this write met a redraw: to a later one, a missing or empty box is no answer. */
  waited = false;
  private left = REDRAW_WAIT_MS;
  private bare = EMPTY_BOX;
  private readonly words = new Set<string>();

  constructor(private readonly now: () => number = () => performance.now(), private readonly wait: (ms: number) => Promise<void> = pause) {}

  /** The box as the paste found it, with nothing typed in it: empty, or Claude's own tip. */
  untyped(box: string | null): void {
    if (box !== null) this.bare = compact(box);
  }

  /** The box on one read after the paste. `typed`: its colours say these are no words of Claude's own. */
  shows(box: string | null, typed = false): void {
    const words = compact(box ?? EMPTY_BOX);
    if (words !== EMPTY_BOX && (typed || words !== this.bare)) this.words.add(words);
  }

  /**
   * Whether the box showed these words and no others since the paste. Claude's `[Pasted text #1 +2 lines]` names only a
   * line count, so another paste can match ours: it counts only while nothing else was seen in its place.
   */
  only(box: string): boolean {
    return this.words.size === 1 && this.words.has(compact(box));
  }

  /**
   * `check` is every check the write rests on, asked whole each time. `still` says whether the send may go on: asked
   * before each new look, and once a write that waited passes. False (cancelled, another target, somebody typed) ends it.
   */
  async passes(check: () => Promise<ClaudeInputLook>, still: () => boolean): Promise<boolean> {
    let look = await check();
    if (look !== "redrawing") return look === "ready" && (!this.waited || still());
    this.waited = true;
    const until = this.now() + this.left;
    while (look === "redrawing") {
      const left = until - this.now();
      if (left <= 0 || !still()) break;
      await this.wait(Math.min(REDRAW_POLL_MS, left));
      if (!still()) break;
      look = await check();
    }
    this.left = Math.max(0, until - this.now());
    return look === "ready" && still();
  }
}
