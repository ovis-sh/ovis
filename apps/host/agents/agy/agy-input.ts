import { isCustomAgyStatusRow } from "../../dialogs/agy.ts";
import { paneRead } from "../../herdr/client.ts";
import { promptBoxEmpty, promptBoxHintOnly } from "../common/start-screen.ts";

/** Agy can show a grey mode hint in an empty editor. Read colors last, since typing
 * the hint's own words leaves the text unchanged but takes the grey away. */
export async function agyInputEmpty(paneId: string, initial?: string): Promise<boolean | null> {
  try {
    const live = async () => (await paneRead({ paneId, source: "detection", format: "text" })).text;
    const screen = initial ?? await live();
    const empty = promptBoxEmpty(screen, ">", "", isCustomAgyStatusRow);
    if (empty !== false) return empty;
    // Grey alone cannot rule out a folded paste. Match the mode row inside the live box.
    const hint = /^[ \t]*> ((?:Auto|Accept-edits|Plan|Best-of-N) mode: .+)$/mu.exec(screen)?.[1]?.trimEnd();
    if (!hint || promptBoxEmpty(screen, ">", hint, isCustomAgyStatusRow) !== true) return false;
    if (await live() !== screen) return false;
    const ansi = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
    return promptBoxHintOnly(screen, ansi, ">");
  } catch { return false; }
}
