/**
 * A bridge update whose helper (the bundle the PC runs its bridge from) could not be downloaded: a release page that has
 * it a little later than the app, or a connection that failed. The update goes on by itself, through the same waits as a
 * PC that cannot be reached: the reconnect finds the older bridge again and starts the update anew.
 */

/** where no try follows by itself: a PC being added, one a password signed in to, or one whose bridge update was not approved */
export const HELPER_UNAVAILABLE = "The Ovis helper for this PC could not be downloaded. Try again in a few minutes.";
export const HELPER_LATER = "The Ovis helper for this PC could not be downloaded yet. Ovis tries again by itself.";

/** Nothing of the helper came, or not all of it. One that came and is not the right one is no such failure. */
export class HelperUnavailable extends Error {
  constructor(cause: unknown) { super(HELPER_UNAVAILABLE, { cause }); }
}

/** a PC's update, as far as it may run with nobody asked again */
export interface UnaskedUpdate {
  /** its row, and what that says */
  machine: { error: string | null };
  /** a person cancelled it: it waits for a press */
  updateCancelled?: boolean;
  /** it waits for its helper, and who approved it: a person's press, or the automatic updates while they are on */
  awaitsHelper?: "press" | "automatic" | undefined;
}

/** `pressed`: a person started this try; one the server started goes on for whom it was approved by before. */
export function helperMissed(pc: UnaskedUpdate, pressed: boolean): void {
  if (pc.awaitsHelper !== "press") pc.awaitsHelper = pressed ? "press" : "automatic";
}

/** Whether an older bridge just found is updated now. With `automatic` updates off, a press approved its update until that ran. */
export function updatesUnasked(pc: UnaskedUpdate, automatic: boolean): boolean {
  return pc.updateCancelled !== true && (automatic || pc.awaitsHelper === "press");
}

/** A person cancelled the update: it, and what approved it, ends until the next press. */
export function updateCancelled(pc: UnaskedUpdate): void {
  pc.updateCancelled = true;
  helperSettled(pc);
}

/** The update ended in another way, or the person turned the PC off: the next one asks again, and the row no longer promises a try. */
export function helperSettled(pc: UnaskedUpdate): void {
  pc.awaitsHelper = undefined;
  if (pc.machine.error === HELPER_LATER) pc.machine.error = null;
}
