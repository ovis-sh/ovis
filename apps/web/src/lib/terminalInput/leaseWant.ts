/**
 * One terminal's want of its pane's typing lease (leaseDemand.ts), as the screen shows it:
 * - A key's echo is proven only by what that key must change: a line ended (Enter, Ctrl+C, any key not guessed as an
 *   edit) by the line editor stopping or drawing a new prompt; an edit by the guessed line having nothing left awaiting
 *   its echo. Output that merely came after the key proves nothing: it may be an older key's echo.
 * - A prompt asks for the lease ahead of its first key only if it is one this terminal saw the line editor echo at (a
 *   line confirmed there, on the same screen lifetime: bracketed paste going on alone does not show a program echoes),
 *   and only when it first shows: parsed, live (not a replay or a paint), in the view that has the keyboard's focus and
 *   is not scrolled back, on a screen open to guesses, with prediction on. A prompt that did not qualify then never asks
 *   later.
 */
import type { LeaseWant } from "./leaseDemand.ts";
import type { PredictLease, PredictScreen } from "./predict.ts";

const promptLeftOf = (screen: PredictScreen, at: { readonly x: number; readonly y: number }): string =>
  screen.row(at.y).slice(0, at.x).map((cell) => cell.text || " ").join("");

export class TerminalWant implements LeaseWant {
  /** the latest key's echo still to show: a line's end (the line editor's stops and starts when it went), or an edit's */
  private awaiting: { readonly line: true; readonly ends: number; readonly started: number } | { readonly line: false } | null = null;
  /** the last prompt (lineEditorStarted) judged */
  private promptSeen = 0;
  /** the prompt a line was confirmed at, on the screen's lifetime then */
  private recognized: { readonly prompt: string; readonly lifetime: number } | null = null;
  private gone = false;

  constructor(private readonly screen: PredictScreen) {}

  eligible(of: object, prompt: boolean): boolean {
    const screen = this.screen;
    if (this.gone || screen.lease() !== of || screen.mode() === "off" || !screen.open()) return false;
    return !prompt || (screen.focused() && screen.lineEditor() && screen.cursor() !== null);
  }

  /** a key went to the pane under `lease`; `line`: one that ends the line rather than editing it */
  sent(lease: PredictLease, line: boolean): void {
    lease.typing(this);
    this.awaiting = line ? { line, ends: this.screen.lineEditorEnds(), started: this.screen.lineEditorStarted() } : { line };
  }

  /** a guessed line was seen echoed at `prompt`: the line editor there echoes */
  confirmed(prompt: string): void {
    this.recognized = { prompt, lifetime: this.screen.lifetime() };
  }

  /**
   * Each frame, once the guesses were judged: `settled` says the live guessed line has nothing awaiting its echo, `at` is
   * the cursor on the live view (null scrolled back), and a prompt counts only if drawn after `promptAfter`.
   */
  tend(lease: PredictLease, at: { readonly x: number; readonly y: number } | null, settled: boolean, promptAfter: number): void {
    const screen = this.screen;
    const awaiting = this.awaiting;
    if (awaiting !== null && (awaiting.line ? screen.lineEditorEnds() !== awaiting.ends || screen.lineEditorStarted() !== awaiting.started : settled)) {
      this.awaiting = null;
      lease.echoed(this);
    }
    const started = screen.lineEditorStarted();
    if (started !== this.promptSeen) {
      this.promptSeen = started;
      if (started > promptAfter && screen.parsed() >= screen.received() && at !== null && this.eligible(lease, true) && this.knows(at)) {
        lease.prompted(this);
        return;
      }
    }
    lease.recheck();
  }

  /** another pane: nothing seen on this one counts there, and the prompt shown now is judged already */
  reset(): void {
    this.awaiting = null;
    this.recognized = null;
    this.promptSeen = this.screen.lineEditorStarted();
  }

  /** the terminal goes: it wants nothing any more */
  dispose(): void {
    this.gone = true;
    this.screen.lease()?.recheck();
  }

  private knows(at: { readonly x: number; readonly y: number }): boolean {
    const recognized = this.recognized;
    return recognized !== null && recognized.lifetime === this.screen.lifetime() && promptLeftOf(this.screen, at) === recognized.prompt;
  }
}
