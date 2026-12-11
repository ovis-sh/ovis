/**
 * The one-time move suggestion's answer on its way to the PC that served the page (POST /api/runtime/move-suggestion):
 * held in this tab's session storage under that PC's id until the PC takes it, so a reload in the same tab sends it
 * again, and another PC's page under the same origin never reads it as its own.
 */
const PENDING_PREFIX = "ovis:move-suggestion-answer:";

export function answerPending(pc: string): boolean {
  try { return window.sessionStorage.getItem(PENDING_PREFIX + pc) !== null; }
  catch { return false; } // storage blocked: the answer lives as long as the page
}

export function holdAnswer(pc: string, pending: boolean): void {
  try {
    if (pending) window.sessionStorage.setItem(PENDING_PREFIX + pc, "1");
    else window.sessionStorage.removeItem(PENDING_PREFIX + pc);
  } catch { /* storage blocked: the answer lives as long as the page */ }
}
