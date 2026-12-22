/**
 * Formal TLA-ts model of a Chat send's wait while Claude Code redraws its input box
 * (`apps/host/core/claude-redraw.ts`, used by `submitText` in `apps/host/core/composer.ts`).
 *
 * Imports and drives the production `ClaudeRedraw` class and `claudeLookSays`, which decides each look. The screen counts
 * only when it is read, so each read of a look shows anything at all: Claude draws, a dialog opens or closes, a person
 * types or puts another paste in the place of ours, between two looks or between the two reads of one. Every look and
 * every pause is a promise that one action settles, so the sender can be cut off, and somebody can type in Ovis, between
 * any two steps of the wait.
 *
 * Verifies:
 * - `noForbiddenWrite`, judged at every write: a paste only over a box with nothing typed; Enter only on the message, and
 *   on a folded paste only if no other words were seen since the paste; neither once the sender was cut off or somebody
 *   typed in Ovis during the wait, nor once any read met what stops this write, though it has gone since; one paste and
 *   one Enter at most; and no refusal without a reason.
 * - `oneSecondInAll`: the paste, its second check (herdr-core asks again) and the Enter wait REDRAW_WAIT_MS together.
 *
 * Bounds: 1 send, its paste checked twice and its Enter once, two reads a look, pauses that take 400 or 1,100 ms (a timer
 * can only be late).
 *
 * Left out: how a read of the screen becomes a `ClaudeBox`, and a look's third and fourth read, which
 * `claude-redraw-send.test.ts` drives through the real send; Send anyway's own box; and the moment between the last look
 * and the bytes, where the write's synchronous guard stands. The colours belong to a look's first read, and hold for its
 * second only when both show the same box: a tip that a person typed out is not known for theirs without them. Typing in
 * Herdr's own terminal reaches the send only as words on the screen.
 *
 * Traceability: `apps/host/core/claude-redraw.ts`, `apps/host/core/composer.ts` (`claudeInputLook`, `drawn`)
 */
import { type ClaudeBox, type ClaudeInputLook, claudeLookSays, ClaudeRedraw, REDRAW_WAIT_MS } from "../apps/host/core/claude-redraw.ts";

/**
 * `torn`: read in the middle of a redraw. `taken`: Claude's own tip, typed by a person now. `another`: somebody else's
 * folded paste, of as many lines as ours. `dialog`: whatever waits for a person in the box's place.
 */
type Box = "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog";
const TIP = "❯ Try this";
const wordsOf = (seen: Box): string => seen === "dialog" ? "" : seen === "ours" ? "❯ [Pasted text #1 +2 lines]"
  : seen === "another" ? "❯ [Pasted text #2 +2 lines]" : seen === "words" ? "❯ my own words" : TIP;
const boxOf = (seen: Box): ClaudeBox => seen === "dialog" ? "waits" : seen === "ours" || seen === "another" ? "folded" : "words";

let clock = 0;
/** the sender was cut off, or somebody typed in Ovis: the send may not go on waiting */
let calledOff = false;
let step: "paste" | "paste again" | "Enter" | "sent" | "refused" = "paste";
let pastes = 0;
let enters = 0;
/** what the send's last look saw and said, and the words its looks saw in the box since the paste */
let sawLast: Box = "tip";
let saidLast: ClaudeInputLook = "redrawing";
let wordsSeen: Box | null = null;
let wordsChanged = false;
let sawStop = false;
let settleLook: ((look: ClaudeInputLook) => void) | null = null;
let settlePause: (() => void) | null = null;
let violation: string | null = null;
let overlong = false;

const redraw = new ClaudeRedraw(() => clock, (ms) => {
  // the clock moves only while the send waits, so it reads what the send has waited so far
  if (clock + ms > REDRAW_WAIT_MS) overlong = true;
  sawLast = "tip";
  return new Promise<void>((resolve) => { settlePause = resolve; });
});
const still = (): boolean => !calledOff;
const look = (): Promise<ClaudeInputLook> => new Promise((resolve) => { settleLook = resolve; });

function write(on: "tip" | "ours"): void {
  if (sawLast !== on && !(on === "ours" && sawLast === "another")) violation = `wrote over ${sawLast}`;
  if (on === "ours" && wordsChanged) violation = "pressed Enter on a paste that took the place of other words";
  if (redraw.waited && !still()) violation = "wrote after the wait was called off";
  if (sawStop) violation = "waited for what stops it to go";
}

function ask(): void {
  void redraw.passes(look, still).then((passed) => {
    if (!passed) {
      if (saidLast === "redrawing" && still() && clock < REDRAW_WAIT_MS) violation = "gave up early";
      step = "refused";
    } else if (step === "paste") {
      step = "paste again";
      ask();
    } else if (step === "paste again") {
      write("tip");
      pastes += 1;
      step = "Enter";
      redraw.waited = false;
      ask();
    } else {
      write("ours");
      enters += 1;
      step = "sent";
    }
  });
}
ask();

/** `claudeInputLook` over the reads of one look. */
function answer(first: Box, last: Box): ClaudeInputLook {
  const at = step === "Enter" ? "Enter" : "paste";
  const typed = (read: Box): boolean | null => read === "torn" || read !== first ? null : read !== "tip";
  if (at === "Enter") for (const read of [first, last]) redraw.shows(wordsOf(read), typed(read));
  const says = claudeLookSays({
    at,
    reads: [boxOf(first), boxOf(last)],
    settled: first === last,
    typed: typed(last),
    holds: at === "Enter" && (last === "ours" || last === "another") && redraw.only(wordsOf(last)),
    again: redraw.waited,
  });
  if (at === "paste" && says === "ready") redraw.untyped(TIP);
  return says;
}

/** The look has made its reads. Our paste is on neither before it is written. */
export const finishLook = (
  first: "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog",
  last: "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog",
): void => {
  if (settleLook === null || (pastes === 0 && (first === "ours" || last === "ours"))) return;
  const done = settleLook;
  settleLook = null;
  sawLast = last;
  for (const read of [first, last]) {
    if (read === "dialog" || (step !== "Enter" && read === "another")) sawStop = true;
    if (step !== "Enter" || wordsChanged || !(read === "ours" || read === "words" || read === "another" || (read === "taken" && first === "taken"))) continue;
    if (wordsSeen !== null && wordsSeen !== read) wordsChanged = true;
    wordsSeen = read;
  }
  saidLast = answer(first, last);
  done(saidLast);
};

export const finishPause = (took: 400 | 1_100): void => {
  if (settlePause === null) return;
  const done = settlePause;
  settlePause = null;
  clock += took;
  done();
};

export const callOff = (): void => { if (settleLook !== null || settlePause !== null) calledOff = true; };

export const noForbiddenWrite = (): boolean => violation === null && pastes <= 1 && enters <= pastes;
export const oneSecondInAll = (): boolean => !overlong;
