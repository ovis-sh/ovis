/**
 * Formal TLA-ts model of `ScreenWaits` (`apps/host/core/screen-waits.ts`).
 *
 * Imports and drives the production `ScreenWaits` class directly, around one pane whose agent opens a dialog or an editor
 * up to twice while messages wait in the queue. A dispatch, a pause and a look are each begun by one action and ended by
 * another, so that a screen opening or closing, a status event, a discarded message and a new one fall between. The
 * queue's side keeps the order of `apps/host/core/pending.ts` and `pending-dispatch.ts`: a dispatch under an open screen
 * is refused, reads the pane blocked where no event came since it began, and asks for a wait; any other ends with its
 * message sent. A new message has the pane's status read again, and the next one goes wherever that says at rest, but
 * while the wait for an editor runs: `drainPending` takes nothing up then.
 *
 * Verifies:
 * - `noQueuedMessageIsForgotten`: while a message waits and none is on its way, the wait goes on. A dialog's may have run
 *   out of its time, an editor's has no end.
 * - `aPaneHasOneWait`: never two at once, however often its queue is refused.
 * - `aClosedScreenLetsTheQueueGo`: two whole looks that found the screen closed are never needed.
 * - `nothingWrongWasLetGo`: the queue is let go only by a look begun after the refusal waited on, while the pane is read
 *   blocked by it or, for an editor, at rest; and a dialog is looked at past its time no more than the once that was due.
 * - `afterAnEditorOnlyALookLetsGo`: no message goes after an editor's refusal before a look has let the queue go, however
 *   often herdr says at rest meanwhile: it can be the "at rest" from before the editor.
 *
 * Bounds: 1 pane, 2 messages, 2 screens, 2 status events, and the ten minutes of a dialog pass once. Left out: how a look tells that a screen is closed (it says what
 * is so as it ends; a dialog's reads the screen and an editor's its processes, in their own tests), a status event that
 * says the agent works, and the turn a sent message starts, which `pending-turn-gate.tla.ts` has.
 *
 * Traceability: `apps/host/core/screen-waits.ts`, `apps/host/core/pending.ts` (`waitForScreen`)
 */
import { ScreenWaits, type ScreenWait } from "../apps/host/core/screen-waits.ts";
import { FULL } from "./bounds.ts";

const SCREENS = FULL ? 3 : 2;
const EVENTS = FULL ? 3 : 2;
const MESSAGES = 2;

let screen: "none" | "dialog" | "editor" = "none";
let screens = 0;
let events = 0;
/** messages ever queued, and those that still wait */
let queued = 1;
let waiting = 1;
/** herdr's status as the queue has it */
let blocked = false;
let mark = 0;
let dispatching: { readonly mark: number } | null = { mark: 0 };
/** ten minutes have passed */
let late = false;
/** the wait for a dialog began after them, so that its own time has not passed */
let beganLate = false;
let looksPastTheTime = 0;

let pausing: (() => void) | null = null;
let looking: { readonly settle: (over: boolean) => void; readonly refusal: number; readonly whole: boolean } | null = null;
/** the refusals so far, of which a wait answers the last */
let refusals = 0;
let refusedBy: "dialog" | "editor" = "dialog";
/** whole looks in a row at a closed screen since the last refusal, which the wait went on after */
let looksAtNothing = 0;
let twoAtOnce = false;
let violation: string | null = null;
/** refused for an editor, and no look has let the queue go since */
let behindEditor = false;
let wentBehindEditor = false;

const runs = (): boolean => pausing !== null || looking !== null;

function dispatch(): void {
  if (dispatching === null && !blocked && waiting > 0 && !waits.forTerminal("p1")) dispatching = { mark };
}

const waits = new ScreenWaits(
  // a message on its way is not queued
  (_pane, wait) => waiting > (dispatching === null ? 0 : 1) && ((mark === wait.mark && blocked) || (wait.terminal === true && !blocked)),
  (_pane, wait) => {
    if (wait.terminal ? blocked && wait.mark !== mark : !blocked || wait.mark !== mark) violation ??= "let go of a queue that an event had moved on";
    if (endedLook !== refusals) violation ??= "let go by a look at an earlier screen";
    behindEditor = false;
    blocked = false;
    dispatch();
  },
  0,
  () => new Promise<void>((resolve) => { if (runs()) twoAtOnce = true; pausing = resolve; }),
  () => late ? 2 : 0,
);
/** the refusal that the look ending now began after */
let endedLook = 0;

export const opens = (what: "dialog" | "editor"): void => {
  if (screen !== "none" || screens >= SCREENS || waiting === 0) return;
  screens += 1;
  screen = what;
  looksAtNothing = 0;
  if (looking !== null) looking = { ...looking, whole: false };
};

export const closes = (): void => {
  if (screen === "none") return;
  screen = "none";
  if (looking !== null) looking = { ...looking, whole: false };
};

/** The pane's status is read again for each message that comes into the queue. */
export const queueAnother = (): void => {
  if (queued >= MESSAGES) return;
  queued += 1;
  waiting += 1;
  blocked = false;
  dispatch();
};

/** The person takes back a message that is not on its way. */
export const discard = (): void => {
  if (waiting === 0 || (waiting === 1 && dispatching !== null)) return;
  waiting -= 1;
  if (waiting === 0) behindEditor = false;
};

/** herdr says again that the agent is at rest, as when its pane is focused. */
export const statusEvent = (): void => {
  if (events >= EVENTS || waiting === 0) return;
  events += 1;
  mark += 1;
  blocked = false;
  dispatch();
};

export const dispatchEnds = (): void => {
  if (dispatching === null) return;
  const began = dispatching;
  dispatching = null;
  if (screen === "none") { waiting -= 1; wentBehindEditor ||= behindEditor; }
  else if (mark === began.mark) {
    // a dialog's ten minutes begin with its refusal, but for one that the wait under way already is for
    if (!runs() || refusedBy === "editor") { beganLate = late; looksPastTheTime = 0; }
    blocked = true;
    refusals += 1;
    refusedBy = screen;
    behindEditor = screen === "editor";
    looksAtNothing = 0;
    const wait: ScreenWait = {
      before: "idle", mark, ...(screen === "editor" ? { forMs: Infinity, terminal: true } : { forMs: 1 }),
      over: () => new Promise<boolean>((settle) => {
        if (late && !beganLate && refusedBy === "dialog" && ++looksPastTheTime > 1) violation ??= "went on looking at a dialog past its time";
        looking = { settle, refusal: refusals, whole: true };
      }),
    };
    waits.begin("p1", wait);
  }
  dispatch();
};

export const pauseEnds = (): void => {
  if (pausing === null) return;
  const go = pausing;
  pausing = null;
  go();
};

export const lookEnds = (): void => {
  if (looking === null) return;
  const { settle, refusal, whole } = looking;
  looking = null;
  endedLook = refusal;
  if (screen === "none" && whole && refusal === refusals && (blocked || refusedBy === "editor")) looksAtNothing += 1;
  settle(screen === "none");
};

export const tenMinutesPass = (): void => { late = true; };

export const noQueuedMessageIsForgotten = (): boolean => waiting === 0 || dispatching !== null || runs() || (late && !beganLate && refusedBy === "dialog");
export const aPaneHasOneWait = (): boolean => !twoAtOnce && !(pausing !== null && looking !== null);
export const aClosedScreenLetsTheQueueGo = (): boolean => looksAtNothing < 2 || (!blocked && refusedBy === "dialog") || waiting === 0;
export const nothingWrongWasLetGo = (): boolean => violation === null;
export const afterAnEditorOnlyALookLetsGo = (): boolean => !wentBehindEditor;
