/**
 * Formal TLA-ts model of a bridge update that waits for its helper (`apps/host/services/machines/helper-retry.ts`).
 *
 * Imports and drives the production functions directly: who approved an update whose helper could not be downloaded, and
 * whether the next connect that finds the older bridge starts it again. Around them, one PC whose tries fail at each
 * step, a person who presses Update, cancels, disconnects and connects the PC and turns automatic updates on and off,
 * and another app that puts the older bridge back.
 *
 * Verifies:
 * - `nobodyIsUpdatedUnasked`: an update starts only while automatic updates are on, or for a press that was not
 *   cancelled, ended or left by a Disconnect since; and never after a Cancel, until a press.
 * - `anApprovedUpdateGoesOn`: a connect that finds the older bridge starts an update while automatic updates are on, and
 *   one that was pressed for and whose helper did not come. That PC does not wait for a second press.
 * - `aToldTryComes`: a PC that says Ovis tries again is on its way to a try, and that one may start: the words go with a
 *   Disconnect, a cancel and the setting turned off. They are read from the row as the server sends it.
 *
 * Bounds: 1 PC, 2 presses, 2 cancels, 1 Disconnect, 2 changes of the setting, 1 bridge put back; downloads and connects
 * may fail for ever. Left out: how long a wait is (`retryLater`), which failure counts as a helper that did not come
 * (`remote-bundle.test.ts`, `helper-retry.test.ts`), a pressed update whose PC goes away before its helper was asked for
 * (it is pressed for again, as before), a PC herdr saved whose bridge was not approved, a PC that
 * signed in with a password (both ask again), a PC moved to
 * another address, other PCs in the queue of updates, and an update refused because too many setups run.
 *
 * Traceability: `lost`, `retryLater`, `reconnect`, `observe`, `patch` and `dropUpdate` in `apps/host/services/machines/machines.ts`,
 * `runSetup` in `apps/host/services/machines/machines-setup.ts`, `queueAutoUpdate`, `updateBridge`, `updateSettings` and `cancelUpdate` in
 * `apps/host/services/machines/machines-updates.ts`
 */
import { HELPER_LATER, helperMissed, helperSettled, updateCancelled, updatesUnasked, type UnaskedUpdate } from "../apps/host/services/machines/helper-retry.ts";

/** `waits`: the timer of its next try runs. `asks`: off, with the Update button. */
type Row = "off" | "waits" | "connects" | "queued" | "updates" | "asks" | "connected";

const pc: UnaskedUpdate = { machine: { error: null } };
let row: Row = "connects";
let automatic = true;
/** a press stands: nothing ended it since */
let pressed = false;
/** and the helper of its update did not come once: the person was told that Ovis tries again */
let pressMissed = false;
/** the update under way was started by a press */
let byPress = false;
let cancelled = false;
let presses = 0;
let cancels = 0;
let disconnects = 0;
let changes = 0;
let putBack = 0;
let unasked = false;
let forgotten = false;

const approved = (): boolean => !cancelled && (automatic || pressed);
/** other words than the promise, whichever: why the PC cannot be reached, or that it is to be updated */
const OTHER = "other";
const asks = (): void => { row = "asks"; pc.machine.error = OTHER; };

export const timerEnds = (): void => { if (row === "waits") row = "connects"; };

/** ssh does not get there, or the PC goes away in the middle of its update */
export const pcIsAway = (): void => {
  if (row !== "connects" && row !== "updates") return;
  if (row === "updates" && byPress && !pressMissed) pressed = false;
  row = "waits";
  pc.machine.error = OTHER;
};

export const olderBridgeFound = (): void => {
  if (row !== "connects") return;
  pc.machine.error = OTHER;
  if (updatesUnasked(pc, automatic)) { row = "queued"; return; }
  if (approved()) forgotten = true;
  helperSettled(pc);
  pressed = false;
  asks();
};

/** its turn in the queue comes: asked once more, as things may have changed */
export const updateStarts = (): void => {
  if (row !== "queued") return;
  if (!updatesUnasked(pc, automatic)) {
    if (approved()) forgotten = true;
    asks();
    return;
  }
  if (!approved()) unasked = true;
  byPress = false;
  row = "updates";
};

export const helperDoesNotCome = (): void => {
  if (row !== "updates") return;
  helperMissed(pc, byPress);
  if (!updatesUnasked(pc, automatic)) {
    if (approved()) forgotten = true;
    helperSettled(pc);
    pressed = false;
    asks();
    return;
  }
  if (pressed) pressMissed = true;
  row = "waits";
  pc.machine.error = HELPER_LATER;
};

export const updateFailsOtherwise = (): void => {
  if (row !== "updates") return;
  helperSettled(pc);
  pressed = false;
  asks();
};

export const updateRuns = (): void => {
  if (row !== "updates") return;
  helperSettled(pc);
  pc.updateCancelled = false;
  pressed = false;
  cancelled = false;
  pc.machine.error = null;
  row = "connected";
};

export const otherAppPutsOlderBridgeBack = (): void => {
  if (row !== "connected" || putBack > 0) return;
  putBack += 1;
  row = "connects";
};

export const personPressesUpdate = (): void => {
  if (row !== "asks" || presses > 1) return;
  presses += 1;
  pressed = true;
  pressMissed = false;
  byPress = true;
  cancelled = false;
  pc.updateCancelled = false;
  row = "updates";
};

export const personCancels = (): void => {
  if (cancels > 1 || (row !== "updates" && row !== "queued" && !(row === "waits" && pc.awaitsHelper))) return;
  cancels += 1;
  cancelled = true;
  pressed = false;
  updateCancelled(pc);
  if (row === "updates") { row = "waits"; pc.machine.error = null; }
};

export const personDisconnects = (): void => {
  if (row === "off" || disconnects > 0) return;
  disconnects += 1;
  helperSettled(pc);
  pressed = false;
  row = "off";
};
export const personConnects = (): void => { if (row === "off") row = "connects"; };

export const settingChanges = (): void => {
  if (changes > 1) return;
  changes += 1;
  automatic = !automatic;
  if (!pc.awaitsHelper || updatesUnasked(pc, automatic)) return;
  helperSettled(pc);
  if (row === "waits" || row === "connects") asks();
};

export const nobodyIsUpdatedUnasked = (): boolean => !unasked;
export const anApprovedUpdateGoesOn = (): boolean => !forgotten;
export const aToldTryComes = (): boolean => pc.machine.error !== HELPER_LATER || ((row === "waits" || row === "connects") && approved());
