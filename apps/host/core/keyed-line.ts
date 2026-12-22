import { PASTED_NOT_SENT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { codexSidebarVisible } from "../agents/codex/codex-display-screen.ts";
import { paneContext, typingRoots } from "../agents/common/pane-context.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { HerdrError, paneRead } from "../herdr/client.ts";
import { paneProcessRoots } from "../panes/transcript-paths.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { hostTakesKeys, KeyedPaste, takesKeys } from "./keyed-paste.ts";
import { queueBoxEnds } from "./native-queue.ts";

/**
 * The longest line the terminal's input line types raw; a longer one goes to the pane's agent as its prompt.
 * Typed raw, a line reaches the program in pty-sized reads, and Claude Code took each full one for a paste of
 * its own and dropped it before the Enter came: only the tail was sent (#1174). Lines of about 400 characters
 * still arrived whole; 200 (at most 600 bytes) stays well under the smallest read seen, 1,022 bytes.
 */
export const TYPED_LINE_MAX = 200;

const BOX_READ_MS = 2_000;
const unsent = (): HerdrError => new HerdrError("pasted_not_sent", PASTED_NOT_SENT_MESSAGE);

/**
 * A line of the terminal's own input line, with its Enter, for an agent that takes it as keys (keyed-paste.ts). Like the
 * keyboard it goes behind whatever stands in the box, so the waits ask only for a box that ends with it. Undefined, and the
 * line goes as it always did, for every other agent and host, for an Enter alone, and while the agent's box is not on the
 * screen (a question or a list there takes the line) or a Side Chat is: one of the two boxes takes it, and we cannot tell which.
 */
export async function keyedLine(paneId: string, line: string, authorize: () => void) {
  if (!hostTakesKeys() || !line.trim()) return undefined;
  const roots = await paneProcessRoots(paneId, null);
  const agent = await paneContext(paneId, typingRoots(roots)).then((pane) => pane.agent, () => null);
  if (!takesKeys(agent, roots.processes)) return undefined;
  const read = () => paneRead({ paneId, source: "detection", format: "text", timeoutMs: BOX_READ_MS }).then(({ text }) => text, () => null);
  const before = await read(), boxShown = (screen: string): boolean => boxOnScreen(agent)?.shown(screen) === true;
  if (before === null || !boxShown(before) || codexSidebarVisible(before)) return undefined;
  const look = async () => {
    const screen = await read();
    if (screen === null) return "unread";
    // a question in the place of the box may have our words
    return boxShown(screen) ? queueBoxEnds(agent, before, screen, line) : "other";
  };
  let mark: number | undefined;
  const still = (): boolean => {
    try { authorize(); } catch { return false; }
    return mark === inputLedger.inputMark(paneId);
  };
  const keyed = new KeyedPaste(look, still);
  return {
    unsent,
    /** Right behind the line: whatever is written into the pane from here on is somebody else's. */
    typed: (): void => { mark = inputLedger.inputMark(paneId); },
    /** The last look, right before the Enter. */
    holds: async (): Promise<boolean> => await look() === "ours",
    async shown(): Promise<void> {
      if (await keyed.shown(line.length)) return;
      authorize();
      throw unsent();
    },
    async left(): Promise<void> {
      const box = await keyed.left();
      if (box === "unread") throw new HerdrError("timeout", "the pane did not confirm the line after its Enter");
      if (box !== "other") throw unsent();
    },
  };
}
