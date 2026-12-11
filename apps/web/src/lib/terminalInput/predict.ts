/**
 * Typing drawn before the pane echoes it. At a shell-like prompt a key that left (terminalTyping.ts sendTyped) is drawn
 * at once as a guess the renderer paints over libghostty's cells (ghostty/renderer.ts setPatch); nothing is ever written
 * into the terminal, so its history, copy, search and screen reads only see the pane's own bytes.
 *
 * Guesses come in epochs (the idea Mosh published). A new epoch is tentative: its guesses are kept but not drawn until a
 * drawn frame shows one of them in its cell, the cell having changed to it. A prompt that does not echo (a password, a
 * script's `read -s`, `stty -echo`) never shows one, so nothing typed there is ever drawn. A guess the screen
 * contradicts, or one older than four echo round trips, ends the epoch in the frame that shows it; a drawn epoch that
 * ends so stops all guessing until the next prompt. Only printable ASCII, Backspace, raw Left and Right, and Home and
 * End are guessed; any other key, a paste, or output that leaves the row ends the epoch.
 */
import type { ReadTimers } from "../secretScreen.ts";

export type PredictiveEcho = "auto" | "always" | "off";
export const PREDICTIVE_ECHO_CHOICES: readonly PredictiveEcho[] = ["auto", "always", "off"];

/** What the predictor reads of the terminal: the live screen (not a view scrolled back), its gates and the setting. */
export interface PredictScreen {
  cols(): number;
  /** the pane's cursor on the live screen, or null while the view is scrolled back (guesses are then hidden, not dropped) */
  cursor(): { readonly x: number; readonly y: number } | null;
  /** the text a cell of the live screen shows, "" for a blank one */
  cellText(x: number, y: number): string;
  cellWidth(x: number, y: number): number;
  /** a guess may be drawn: the normal screen, the cursor shown, no synchronized update, no masked prompt, no composition */
  open(): boolean;
  mode(): PredictiveEcho;
  requestFrame(): void;
}

export interface PredictedCell { readonly x: number; readonly text: string }
/** what a frame draws over the screen: guessed cells by row, and the cursor where the guesses leave it, if elsewhere */
export interface PredictionPatch {
  readonly rows: ReadonlyMap<number, readonly PredictedCell[]>;
  readonly cursor: { readonly x: number; readonly y: number } | null;
}
export const NO_PREDICTION: PredictionPatch = { rows: new Map(), cursor: null };

/** Auto draws guesses once the echo round trip is above this, and stops only once it is below AUTO_OFF_MS */
const AUTO_ON_MS = 60;
const AUTO_OFF_MS = 30;
const EXPIRY_MIN_MS = 250;
/** the composition echo hold's cap (composition.ts ECHO_CAP_MS), also the expiry before any round trip was measured */
const EXPIRY_MAX_MS = 2500;

type Edit = { readonly kind: "insert"; readonly text: string } | { readonly kind: "erase" | "left" | "right" | "home" | "end" };
const KEYS: Readonly<Record<string, Exclude<Edit["kind"], "insert">>> = {
  "\x7f": "erase", "\b": "erase", "\x1b[D": "left", "\x1bOD": "left", "\x1b[C": "right", "\x1bOC": "right",
  "\x1b[H": "home", "\x1bOH": "home", "\x1b[1~": "home", "\x01": "home", "\x1b[F": "end", "\x1bOF": "end", "\x1b[4~": "end", "\x05": "end",
};
/** Enter, Ctrl+C and Ctrl+U: what brings the next prompt, which ends a stop after a wrong guess */
const PROMPT_KEYS = new Set(["\r", "\x03", "\x15"]);

function editOf(data: string): Edit | null {
  if (/^[\x20-\x7e]$/.test(data)) return { kind: "insert", text: data };
  const kind = KEYS[data];
  return kind === undefined ? null : { kind };
}

interface Guess {
  readonly text: string;
  /** what the cell may show while the pane has not caught up: what it showed, and earlier guesses for it */
  readonly was: ReadonlySet<string>;
  /** the cell changes to show it: seeing it proves the pane echoes */
  readonly witness: boolean;
  readonly sentAt: number;
  expires: number | null;
}

interface Epoch {
  readonly y: number;
  /** the cursor's column when the epoch began, where the line being edited starts */
  readonly anchor: number;
  /** the row's text left of the anchor, the prompt: output that changes it is no echo */
  readonly prompt: string;
  confirmed: boolean;
  /** the guessed text from the anchor to the last column, and the guessed cursor in it */
  line: readonly string[];
  cur: number;
  readonly guesses: Map<number, Guess>;
  cursorExpires: number | null;
  cursorPending: boolean;
}

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "epoch"; readonly epoch: Epoch }
  /** after a drawn guess was wrong: `prompt`, where the cursor was when a prompt key went, until it moves */
  | { readonly kind: "suspended"; readonly prompt: { readonly x: number; readonly y: number } | null };
const IDLE: State = { kind: "idle" };

const knownEnd = (line: readonly string[]): number => {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") end--;
  return end;
};

export class EchoPredictor {
  private state: State = IDLE;
  private srtt: number | null = null;
  private autoOn = false;
  private timer: unknown = null;

  constructor(private readonly screen: PredictScreen, private readonly timers: ReadTimers) {}

  /** a key that left for the pane (`predictable`: plain typing, not a chord, a paste, a named key or a held pane's) */
  typed(data: string, predictable: boolean): void {
    if (this.screen.mode() === "off") { this.drop(); return; }
    switch (this.state.kind) {
      case "suspended":
        if (PROMPT_KEYS.has(data)) this.state = { kind: "suspended", prompt: this.screen.cursor() };
        return;
      case "idle": case "epoch": break;
    }
    const edit = predictable ? editOf(data) : null;
    const epoch = edit === null ? null : this.state.kind === "epoch" ? this.state.epoch : this.begin();
    if (edit === null || epoch === null || !this.apply(epoch, edit)) { this.end(); return; }
    this.screen.requestFrame();
  }

  /** Run as a frame is drawn, before its rows are painted: judges the guesses against the screen and returns the patch. */
  frame(): PredictionPatch {
    if (this.screen.mode() === "off") { this.drop(); return NO_PREDICTION; }
    const at = this.screen.cursor();
    switch (this.state.kind) {
      case "idle": return NO_PREDICTION;
      case "suspended": {
        const { prompt } = this.state;
        if (prompt !== null && at !== null && (at.x !== prompt.x || at.y !== prompt.y)) this.state = IDLE;
        return NO_PREDICTION;
      }
      case "epoch": return at === null ? NO_PREDICTION : this.judge(this.state.epoch, at);
    }
  }

  /** a new attach, a resize: every guess goes, and the next key waits for its echo */
  drop(): void { this.end(); }

  /** another pane: the round trip measured is that pane's too */
  reset(): void {
    this.drop();
    this.srtt = null;
    this.autoOn = false;
  }

  private begin(): Epoch | null {
    const at = this.screen.cursor();
    if (at === null || !this.screen.open()) return null;
    const line: string[] = [];
    for (let x = at.x; x < this.screen.cols(); x++) {
      if (this.screen.cellWidth(x, at.y) !== 1) return null;
      line.push(this.screen.cellText(x, at.y) || " ");
    }
    const epoch: Epoch = { y: at.y, anchor: at.x, prompt: this.prompt(at.x, at.y), confirmed: false, line, cur: 0, guesses: new Map(), cursorExpires: null, cursorPending: false };
    this.state = { kind: "epoch", epoch };
    return epoch;
  }

  private prompt(anchor: number, y: number): string {
    let text = "";
    for (let x = 0; x < anchor; x++) text += this.screen.cellText(x, y) || " ";
    return text;
  }

  /** false when the key cannot be guessed (a line about to wrap): the epoch ends */
  private apply(epoch: Epoch, edit: Edit): boolean {
    const next = [...epoch.line];
    const end = knownEnd(next);
    let cur = epoch.cur;
    switch (edit.kind) {
      case "insert":
        if (Math.max(end, cur) + 1 >= next.length - 1) return false;
        next.splice(cur++, 0, edit.text);
        next.pop();
        break;
      case "erase":
        if (cur === 0) return true;
        next.splice(--cur, 1);
        next.push(" ");
        break;
      case "left": if (cur === 0) return true; cur--; break;
      case "right": if (cur >= end) return true; cur++; break;
      case "home": cur = 0; break;
      case "end": cur = end; break;
    }
    const now = this.timers.now();
    for (let i = 0; i < next.length; i++) {
      if (next[i] === epoch.line[i]) continue;
      const x = epoch.anchor + i;
      const was = new Set(epoch.guesses.get(x)?.was);
      was.add(epoch.line[i]!).add(this.screen.cellText(x, epoch.y) || " ");
      epoch.guesses.set(x, { text: next[i]!, was, witness: !was.has(next[i]!), sentAt: now, expires: null });
    }
    epoch.line = next;
    epoch.cur = cur;
    epoch.cursorPending = true;
    epoch.cursorExpires = null;
    return true;
  }

  private judge(epoch: Epoch, at: { readonly x: number; readonly y: number }): PredictionPatch {
    if (!this.screen.open() || at.y !== epoch.y || this.prompt(epoch.anchor, epoch.y) !== epoch.prompt) {
      this.end();
      return NO_PREDICTION;
    }
    const now = this.timers.now();
    const expiry = this.srtt === null ? EXPIRY_MAX_MS : Math.min(EXPIRY_MAX_MS, Math.max(EXPIRY_MIN_MS, 4 * this.srtt));
    let wrong = false;
    for (const [x, guess] of epoch.guesses) {
      guess.expires ??= now + expiry;
      const shown = this.screen.cellText(x, epoch.y) || " ";
      if (shown === guess.text) {
        epoch.guesses.delete(x);
        if (guess.witness) { epoch.confirmed = true; this.sample(now - guess.sentAt); }
      } else if (!guess.was.has(shown) || now >= guess.expires) wrong = true;
    }
    const cursorX = epoch.anchor + epoch.cur;
    if (epoch.cursorPending) {
      epoch.cursorExpires ??= now + expiry;
      if (at.x === cursorX) epoch.cursorPending = epoch.guesses.size > 0;
      else if (now >= epoch.cursorExpires) wrong = true;
    }
    if (wrong) {
      const drawn = epoch.confirmed;
      this.end();
      if (drawn) this.state = { kind: "suspended", prompt: null };
      return NO_PREDICTION;
    }
    this.arm(epoch, now);
    if (!epoch.confirmed || !(this.screen.mode() === "always" || this.autoOn)) return NO_PREDICTION;
    const cells = [...epoch.guesses].sort(([a], [b]) => a - b).map(([x, guess]) => ({ x, text: guess.text }));
    const cursor = epoch.cursorPending && at.x !== cursorX ? { x: cursorX, y: epoch.y } : null;
    return cells.length === 0 && cursor === null ? NO_PREDICTION : { rows: cells.length === 0 ? new Map() : new Map([[epoch.y, cells]]), cursor };
  }

  private sample(ms: number): void {
    this.srtt = this.srtt === null ? ms : this.srtt * 7 / 8 + ms / 8;
    if (this.srtt > AUTO_ON_MS) this.autoOn = true;
    else if (this.srtt < AUTO_OFF_MS) this.autoOn = false;
  }

  /** a frame at the first expiry, so a guess that never comes back is judged without output to draw */
  private arm(epoch: Epoch, now: number): void {
    this.disarm();
    let first = epoch.cursorPending && epoch.cursorExpires !== null ? epoch.cursorExpires : Infinity;
    for (const guess of epoch.guesses.values()) if (guess.expires !== null && guess.expires < first) first = guess.expires;
    if (first === Infinity) return;
    this.timer = this.timers.setTimeout(() => { this.timer = null; this.screen.requestFrame(); }, Math.max(0, first - now));
  }

  private disarm(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  private end(): void {
    this.disarm();
    this.state = IDLE;
  }
}
