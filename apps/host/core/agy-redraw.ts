import { agyUnusedProcess, agyVisit, agyVisitStore } from "../agents/agy/agy-store.ts";
import { agyStartScreenCleared } from "../agents/common/start-screen.ts";
import { agySelection } from "../panes/agy-selection.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { type ClaudeInputLook, REDRAW_WAIT_MS, RedrawWait } from "./claude-redraw.ts";

/**
 * agySelection for a send: an unused Agy caught between clearing its start screen and drawing it again is looked at
 * again (RedrawWait). The process in front before that first look is the only one a later look may select. Another process or
 * conversation, any other screen, somebody typing in the pane, or a runtime that does not answer in time ends the wait.
 *
 * Herdr 1 keeps a column of a pane for its scrollbar and reports the pane's size without saying so. Ovis's first attach
 * to the pane, often the send's own, then makes the terminal a column wider, and Agy 1.6.2 clears its screen and draws
 * it again for about 170 ms, just as the send looks.
 */
export async function agySelectionToSend(paneId: string, pasted?: string): Promise<string | null> {
  const typed = inputLedger.inputMark(paneId), pane = { agent: "agy", pane_id: paneId };
  const until = performance.now() + REDRAW_WAIT_MS;
  /** The answer, or null once the wait is over: a call to the runtime has a far longer limit of its own. */
  const inTime = async <T>(answer: Promise<T>): Promise<T | null> => {
    const late = Promise.withResolvers<null>();
    const timer = setTimeout(() => late.resolve(null), Math.max(0, until - performance.now()));
    return await Promise.race([answer, late.promise]).finally(() => clearTimeout(timer));
  };
  // Known before the first read of the screen: named only after a blank one, it could be an Agy that has just taken its place
  const unused = agyVisitStore(paneId) === null ? await inTime(agyUnusedProcess(pane).catch(() => null)) : null;
  let screen: string | undefined;
  const seen = (text: string): void => { screen = text; };
  let selection = await agySelection(paneId, pasted, seen);
  if (selection !== null || unused === null) return selection;
  const visit = agyVisit(paneId);
  let first = true;
  const look = async (): Promise<ClaudeInputLook> => {
    if (!first) {
      screen = undefined;
      selection = await inTime(agySelection(paneId, pasted, seen));
      if (selection !== null) return selection === `${unused}:${visit}` ? "ready" : "refused";
    }
    first = false;
    if (screen === undefined || !agyStartScreenCleared(screen)) return "refused";
    return await inTime(agyUnusedProcess(pane)) === unused ? "redrawing" : "refused";
  };
  return await new RedrawWait().passes(look, () => agyVisit(paneId) === visit && inputLedger.inputMark(paneId) === typed) ? selection : null;
}
