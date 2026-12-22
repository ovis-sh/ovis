export const MOVE_PROGRESS_EVENT = "ovis:move-progress";

let asked = false;

/**
 * Asks Settings → Runtime to open the move's own dialog (a move just started from the one-time suggestion, which may
 * wait for busy panes): kept until Settings takes it, so a page that opens only after this still opens the dialog.
 */
export function askMoveProgress(): void {
  asked = true;
  window.dispatchEvent(new Event(MOVE_PROGRESS_EVENT));
}

/** Whether the move's dialog was asked for, taken once. */
export function takeMoveProgress(): boolean {
  const was = asked;
  asked = false;
  return was;
}
