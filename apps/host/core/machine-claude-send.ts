import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { ClientMessage } from "../../../packages/protocol/protocol.ts";
import { machineClaudeNow } from "../agents/claude/claude-selection.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { HerdrError, paneGet } from "../herdr/client.ts";
import { noteSubmitted, prepareCommandSend } from "../panes/command-sends.ts";
import type { Writer } from "../terminal/input-ledger.ts";
import { inputController } from "../terminal/input-ledger.ts";
import { targetChanged } from "./pending-dispatch.ts";

export const MACHINE_HOLD_MESSAGE = "Ovis cannot keep a message for later for Claude Code on another PC. Send it now: if Claude is working, it takes the message next.";
const MACHINE_SILENT_MESSAGE = "The other PC did not say which conversation is open in this terminal. Send it again.";

type Submit = Extract<ClientMessage, { type: "submit" }>;

/** A chat message for the agent: no typed line, held copy, or answer to a box or a withheld Enter, which this PC's own path reads the screen for. */
const plain = (message: Submit): boolean => message.typed !== true && message.resend_id === undefined
  && message.clear_draft === undefined && message.withheld === undefined;

/**
 * A message to the Claude Code of another machine of the core: hc's own send, one call, whose paste, Enter, wait for a
 * draft typed there and refusal over an open dialog are made where the terminal is. The guarded paste of a Claude here
 * (composer.ts) looks at processes and the screen some eighty times, which is no way to send over ssh. The machine is asked
 * once, right before the write, whether the conversation is still the one the message was written for. One sent while
 * Claude works is queued by Claude Code itself. False: not such a message, and nothing was done.
 */
export async function sendToMachineClaude(message: Submit, text: string, writer: () => Writer, lifetime: () => string | undefined, mayType: () => void): Promise<boolean> {
  if (hcMachine() === null || !plain(message)) return false;
  const paneId = message.pane_id, pane = await paneGet(paneId);
  if (pane.agent !== "claude") return false;
  // the queue types a held message with the guarded paste too, and would refuse it as another conversation's
  if (message.delivery === "hold") throw new HerdrError("agent_not_ready", MACHINE_HOLD_MESSAGE);
  const command = prepareCommandSend(pane, text);
  if (command?.withheld) { noteSubmitted(paneId, text, command); return true; }
  const target = message.expected_target ?? message.pending_target;
  let refused: unknown;
  const guard = (): boolean => { try { mayType(); return true; } catch (error) { refused = error; return false; } };
  const confirm = async (): Promise<boolean> => {
    if (target === undefined) return true;
    const now = await machineClaudeNow({ ...pane, agent_session: null });
    if (now !== null && sessionBinding(now, lifetime()) === target) return true;
    refused = now === null ? new HerdrError("agent_not_ready", MACHINE_SILENT_MESSAGE) : targetChanged("machine-claude-changed");
    return false;
  };
  const sentAt = Date.now();
  try { await inputController.promptAgent(writer(), paneId, text, guard, confirm); }
  catch (error) { throw refused ?? error; }
  noteSubmitted(paneId, text, command, sentAt);
  return true;
}
