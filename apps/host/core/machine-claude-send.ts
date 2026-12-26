import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { ClientMessage } from "../../../packages/protocol/protocol.ts";
import { canQueueText } from "../../../packages/protocol/submit.ts";
import { AGENT_INPUT_DRAFT_MESSAGE, MACHINE_SWITCHED_MESSAGE, MACHINE_UNCONFIRMED_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { closeMention } from "../agents/common/command-driver.ts";
import { claudeInputDraft } from "../agents/claude/claude-input.ts";
import { claudeGeneration, machineClaudeNow, onMachineClaude } from "../agents/claude/claude-selection.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { HerdrError, paneGet, paneRead } from "../herdr/client.ts";
import { noteSubmitted, prepareCommandSend } from "../panes/command-sends.ts";
import type { Writer } from "../terminal/input-ledger.ts";
import { inputController } from "../terminal/input-ledger.ts";
import { claudeBox } from "./claude-box.ts";
import { closeBackslash, refusedFirstWrite } from "./composer.ts";
import { targetChanged } from "./pending-dispatch.ts";

export const MACHINE_HOLD_MESSAGE = "Ovis cannot keep a message for later for Claude Code on another PC. Send it now: if Claude is working, it takes the message next.";
export const MACHINE_COMMAND_MESSAGE = "Claude is working, and Ovis cannot keep a command for later on another PC. Send it when Claude is done.";
const MACHINE_SILENT_MESSAGE = "The other PC did not say which conversation is open in this terminal; nothing was typed. Send it again.";
const MACHINE_BOX_MESSAGE = "Claude Code shows no input box in the terminal, as under a menu or a question. Close it there, then send.";
/** Claude's commands that change or end the conversation in the terminal themselves. */
const LEAVES = /^\s*\/(?:clear|new|reset|resume|continue|branch|fork|exit|quit|background|bg)(?:\s|$)/u;
/**
 * An answer that took longer than this (a send over ssh takes some 0.5 s) may be to a send hc held for somebody typing
 * there, who may have opened a menu since the box was read. hc does not tell: it calls a send that a menu took `started`.
 */
const HELD_MS = 1_500;

type Submit = Extract<ClientMessage, { type: "submit" }>;

/** A chat message for the agent: no typed line, held copy, or answer to a box or a withheld Enter, which this PC's own path reads the screen for. */
const plain = (message: Submit): boolean => message.typed !== true && message.resend_id === undefined
  && message.clear_draft === undefined && message.withheld === undefined && message.send_anyway === undefined;

/** What stands where Claude's input box should be empty, or null. One read, colors included: they tell its grey suggestion from a draft. */
async function boxTaken(paneId: string): Promise<HerdrError | null> {
  const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  const screen = Bun.stripANSI(colors), box = claudeBox(screen, colors, undefined);
  if (box === "none" || box === "waits") return new HerdrError("agent_not_ready", MACHINE_BOX_MESSAGE);
  return box === "empty" || !claudeInputDraft(screen, colors) ? null : new HerdrError("input_draft", AGENT_INPUT_DRAFT_MESSAGE);
}

interface Send {
  readonly writer: () => Writer;
  readonly lifetime: () => string | undefined;
  /** Takes the sender's right to type in the pane as it is now. What it returns throws once that is lost: asked right before the write. */
  readonly lease: () => () => void;
  /** the conversation Ovis knew in this terminal when the message came, for one that names none (claudeGeneration) */
  readonly arrived: string | undefined;
  /** the message may have been typed, whatever is answered: it is never typed again by itself */
  readonly uncertain: () => void;
}

/**
 * A message to the Claude Code of another machine of the core: hc's own send, one call, whose paste and Enter are made
 * where the terminal is. The guarded paste of a Claude here (composer.ts) looks at processes and the screen some eighty
 * times, which is no way to send over ssh. hc cannot hold a send to a conversation and calls Claude idle under its menus,
 * so right before the write the machine is asked whether the conversation is still the one the message was written for,
 * and the screen whether the box is empty; and after it, whether the conversation was still that one. One sent while
 * Claude works is queued by Claude Code itself. False: not such a message, and nothing was done.
 */
export async function sendToMachineClaude(message: Submit, text: string, send: Send): Promise<boolean> {
  if (hcMachine() === null || !plain(message)) return false;
  const paneId = message.pane_id, pane = await paneGet(paneId);
  if (!onMachineClaude(pane)) return false;
  const mayType = send.lease();
  // the queue types a held message with the guarded paste too, and would refuse it as another conversation's
  if (message.delivery === "hold") throw new HerdrError("agent_not_ready", MACHINE_HOLD_MESSAGE);
  if (message.delivery === "queue" && pane.agent_status === "working" && !canQueueText("claude", text)) throw new HerdrError("agent_not_ready", MACHINE_COMMAND_MESSAGE);
  const command = prepareCommandSend(pane, text);
  if (command?.withheld) { noteSubmitted(paneId, text, command); return true; }
  const target = message.expected_target ?? message.pending_target;
  /** Null: the machine does not say. */
  const same = async (): Promise<boolean | null> => {
    const now = await machineClaudeNow({ ...pane, agent_session: null });
    if (now === null) return null;
    return target !== undefined ? sessionBinding(now, send.lifetime()) === target : send.arrived !== undefined && claudeGeneration(paneId) === send.arrived;
  };
  let refused: unknown, wroteAt: number | null = null;
  const guard = (): boolean => { try { mayType(); wroteAt = performance.now(); return true; } catch (error) { refused = error; return false; } };
  const confirm = async (): Promise<boolean> => {
    const [conversation, taken] = await Promise.all([same(), boxTaken(paneId).catch(() => new HerdrError("agent_not_ready", MACHINE_SILENT_MESSAGE))]);
    refused = conversation === null ? new HerdrError("agent_not_ready", MACHINE_SILENT_MESSAGE)
      : conversation ? taken : targetChanged("machine-claude-changed");
    return refused === null;
  };
  const unsure = (why: string): HerdrError => { send.uncertain(); return new HerdrError("submit_changed", why); };
  const sentAt = Date.now();
  try { await inputController.promptAgent(send.writer(), paneId, closeMention(closeBackslash("claude", text)), guard, confirm); }
  catch (error) {
    if (refused) throw refused;
    // a send dropped after a wait (input_draft) is answered by the core here, while the machine may still type it (hc 0.1.23)
    if (wroteAt === null || (refusedFirstWrite(error) && (error as HerdrError).code !== "input_draft")) throw error;
    // the call ended before it left here; hc's own `cancelled` comes as input_draft
    if (error instanceof HerdrError && error.code === "cancelled") throw new HerdrError("agent_not_ready", MACHINE_SILENT_MESSAGE);
    throw unsure(MACHINE_UNCONFIRMED_MESSAGE);
  }
  const held = wroteAt === null || performance.now() - wroteAt > HELD_MS;
  noteSubmitted(paneId, text, command, sentAt);
  const still = LEAVES.test(text) || await same();
  if (!still) throw unsure(still === null ? MACHINE_UNCONFIRMED_MESSAGE : MACHINE_SWITCHED_MESSAGE);
  if (held) throw unsure(MACHINE_UNCONFIRMED_MESSAGE);
  return true;
}
