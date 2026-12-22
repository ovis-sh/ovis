import { agyVisit } from "../agents/agy/agy-store.ts";
import { agyMayBeDrawing, agySelection } from "../panes/agy-selection.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { type ClaudeInputLook, RedrawWait } from "./claude-redraw.ts";

/**
 * agySelection for a send: an unused Agy caught drawing its start screen is looked at again (RedrawWait). Only a whole
 * look that passes gives a selection. Another conversation, a card, or somebody typing in the pane ends the wait.
 *
 * Herdr 1 keeps a column of a pane for its scrollbar and reports the pane's size without saying so. Ovis's first attach
 * to the pane, often the send's own, then makes the terminal a column wider, and Agy 1.6.2 clears its screen and draws
 * it again for about 170 ms, just as the send looks.
 */
export async function agySelectionToSend(paneId: string, pasted?: string): Promise<string | null> {
  const typed = inputLedger.inputMark(paneId);
  let visit: string | undefined, selection: string | null = null;
  const look = async (): Promise<ClaudeInputLook> => {
    selection = await agySelection(paneId, pasted);
    visit ??= agyVisit(paneId);
    if (selection !== null) return "ready";
    return await agyMayBeDrawing(paneId) ? "redrawing" : "refused";
  };
  return await new RedrawWait().passes(look, () => agyVisit(paneId) === visit && inputLedger.inputMark(paneId) === typed) ? selection : null;
}
