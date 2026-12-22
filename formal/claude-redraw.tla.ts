/**
 * Formal TLA-ts model of a Chat send's wait while Claude Code redraws its input box
 * (`apps/host/core/claude-redraw.ts`, used by `submitText` in `apps/host/core/composer.ts`).
 *
 * Imports and drives the production `ClaudeRedraw` class. Every look at the screen and every pause is a promise that one
 * action settles, so each other actor can move between any two steps of the wait: Claude draws, a dialog opens, a person
 * types or puts another paste in the place of ours, the sender is cut off.
 *
 * Verifies:
 * - `noForbiddenWrite`, judged at every write: a paste only over a box with nothing typed; Enter only on the message, and
 *   on a folded paste only if no other words were seen since the paste; neither once the sender was cut off or somebody
 *   typed in Ovis during the wait, nor once any look met a dialog, though it has closed since; one paste and one Enter at
 *   most; and no refusal without a reason.
 * - `oneSecondInAll`: the paste, its second check (herdr-core asks again) and the Enter wait REDRAW_WAIT_MS together.
 *
 * Bounds: 1 send, its paste checked twice and its Enter once, 4 changes of the screen, pauses that take 400 or 1,100 ms
 * (a timer can only be late).
 *
 * Left out: how one look is made of several reads, in what order it asks them and what counts as a redraw, which
 * `claude-redraw-send.test.ts` drives through the real send (its colours always tell a typed suggestion here); and the
 * moment between the last look and the bytes, where the write's synchronous guard stands.
 * Typing in Herdr's own terminal reaches the send only as words on the screen.
 *
 * Traceability: `apps/host/core/claude-redraw.ts`, `apps/host/core/composer.ts` (`claudeInputLook`, `drawn`)
 */
import { type ClaudeInputLook, ClaudeRedraw, REDRAW_WAIT_MS } from "../apps/host/core/claude-redraw.ts";

/**
 * `torn`: read in the middle of a redraw. `taken`: Claude's own tip, typed by a person now. `another`: somebody else's
 * folded paste, of as many lines as ours. `dialog`: whatever waits for a person in the box's place.
 */
type Box = "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog";
const TIP = "❯ Try this";
const OURS = "❯ [Pasted text #1 +2 lines]";
const ANOTHER = "❯ [Pasted text #2 +2 lines]";

let box: Box = "tip";
let changes = 0;
let clock = 0;
let cutOff = false;
let typedInOvis = false;
let step: "paste" | "paste again" | "Enter" | "sent" | "refused" = "paste";
let pastes = 0;
let enters = 0;
/** what the send's last look saw and said, and the words it saw in the box since the paste */
let sawLast: Box = "tip";
let saidLast: ClaudeInputLook = "redrawing";
let wordsSeen: Box | null = null;
let wordsChanged = false;
let sawDialog = false;
let settleLook: ((look: ClaudeInputLook) => void) | null = null;
let settlePause: (() => void) | null = null;
let violation: string | null = null;
let overlong = false;

const redraw = new ClaudeRedraw(() => clock, (ms) => {
  // the clock moves only while the send waits, so it reads what the send has waited so far
  if (clock + ms > REDRAW_WAIT_MS) overlong = true;
  return new Promise<void>((resolve) => { settlePause = resolve; });
});
const still = (): boolean => !cutOff && !typedInOvis;
/** The send has its answer: it asks and writes nothing more, whatever comes after. */
const over = (): boolean => step === "sent" || step === "refused";
const look = (): Promise<ClaudeInputLook> => new Promise((resolve) => { settleLook = resolve; });

function write(on: "tip" | "ours"): void {
  if (sawLast !== on && !(on === "ours" && sawLast === "another")) violation = `wrote over ${sawLast}`;
  if (on === "ours" && wordsChanged) violation = "pressed Enter on a paste that took the place of other words";
  if (redraw.waited && !still()) violation = "wrote after the wait was called off";
  if (sawDialog) violation = "waited for a dialog to close";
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

/** `claudeInputLook`'s answer over this box. */
function answer(): ClaudeInputLook {
  if (box === "dialog") return "refused";
  if (box === "torn") return "redrawing";
  if (step !== "Enter") {
    if (box !== "tip") return "refused";
    redraw.untyped(TIP);
    return "ready";
  }
  const words = box === "tip" || box === "taken" ? TIP : box === "ours" ? OURS : box === "another" ? ANOTHER : "❯ my own words";
  redraw.shows(words, box === "taken");
  return (box === "ours" || box === "another") && redraw.only(words) ? "ready" : "redrawing";
}

export const finishLook = (): void => {
  if (settleLook === null) return;
  const done = settleLook;
  settleLook = null;
  sawLast = box;
  sawDialog ||= box === "dialog";
  if (step === "Enter" && (box === "ours" || box === "words" || box === "taken" || box === "another")) {
    if (wordsSeen !== null && wordsSeen !== box) wordsChanged = true;
    wordsSeen = box;
  }
  saidLast = answer();
  done(saidLast);
};

export const finishPause = (took: 400 | 1_100): void => {
  if (settlePause === null) return;
  const done = settlePause;
  settlePause = null;
  clock += took;
  done();
};

export const screenChanges = (to: "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog", byTypingInOvis: boolean): void => {
  if (over() || changes >= 4 || box === to || (to === "ours" && pastes === 0)) return;
  if (byTypingInOvis && to !== "words" && to !== "taken" && to !== "another") return;
  changes += 1;
  box = to;
  typedInOvis ||= byTypingInOvis;
};

export const cutSenderOff = (): void => { if (!over()) cutOff = true; };

export const noForbiddenWrite = (): boolean => violation === null && pastes <= 1 && enters <= pastes;
export const oneSecondInAll = (): boolean => !overlong;
