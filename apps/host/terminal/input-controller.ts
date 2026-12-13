import { agentPrompt, agentStart, paneSendKeys, paneSendText } from "../herdr/client.ts";
import { decided, handOver, handOverHeld } from "../herdr/channel.ts";
import type { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { lostAtHc } from "../herdr-core/core-wire-parts.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { WindowsControl } from "./windows-control.ts";
import { inputLedger, liveRequest, type Writer } from "./input-ledger.ts";

/**
 * The one way a sink decides a write into `paneId` as `writer`: admitted at the pane's write gate first, then `decide`
 * (every check the write rests on, which may refuse with its refusal), then `write`, the admission held throughout
 * (channel.ts `decided`). No check of the write is asked before the admission: a typing lease's holder could change
 * what it read while the write waited (apps/host/conventions.test.ts holds every sink to it).
 */
export function admitted<T, R = never>(paneId: string, writer: Writer, decide: () => Promise<R | undefined> | R | undefined, write: () => Promise<T>): Promise<T | R> {
  return decided(inputLedger.handOff(paneId, writer), decide, write);
}

interface SendOptions { guard?: (() => boolean) | undefined; confirm?: (() => Promise<boolean>) | undefined; automatic?: boolean | undefined }

function sendText(writer: Writer, paneId: string, text: string, options: SendOptions = {}): Promise<void> {
  return paneSendText(paneId, text, undefined, options.guard, options.confirm, options.automatic, inputLedger.handOff(paneId, writer));
}

function sendKeys(writer: Writer, paneId: string, keys: string[], options: SendOptions = {}): Promise<void> {
  return paneSendKeys(paneId, keys, undefined, options.guard, options.confirm, options.automatic, inputLedger.handOff(paneId, writer));
}

function promptAgent(writer: Writer, paneId: string, text: string, guard?: () => boolean): Promise<void> {
  return agentPrompt(paneId, text, undefined, guard, inputLedger.handOff(paneId, writer));
}

/** herdr's agent.start, whose launch line is typed into the pane's shell (on herdr-core by the adapter's own typing). */
function startAgent(writer: Writer, options: Parameters<typeof agentStart>[0], socketPath?: string, guard?: () => boolean): ReturnType<typeof agentStart> {
  return agentStart(options, socketPath, inputLedger.handOff(options.paneId, writer), guard);
}

/** Preserve synchronous backpressure on attached terminals. A refused write is never buffered for a new connection. */
function attached(writer: Writer, paneId: string, process: { write(data: string): boolean }, data: string): boolean {
  const hand = inputLedger.handOff(paneId, writer);
  return handOver(hand, () => process.write(data));
}

function typeLiteral(writer: Writer, paneId: string, session: CoreAttachSession, data: string): boolean {
  const hand = inputLedger.handOff(paneId, writer);
  return session.typeLiterally(data, hand);
}

function coreInput(writer: Writer, paneId: string, session: CoreAttachSession, data: string, automatic?: boolean): boolean {
  const hand = inputLedger.handOff(paneId, writer);
  return session.write(data, automatic, hand);
}

function windowsInput(writer: Writer, paneId: string, session: WindowsControl, data: string): boolean {
  const hand = inputLedger.handOff(paneId, writer);
  return session.write(data, hand);
}

async function terminalCommand(writer: Writer, paneId: string, text: string, idle: boolean): Promise<void> {
  const hand = inputLedger.handOff(paneId, writer);
  await handOverHeld(hand, () => coreConnection().call("terminal.send", {
    terminal: paneId, text, ...(idle && { if: "idle" as const }),
  }), lostAtHc);
}

/** The native write boundary. The input ledger supplies one hand-off per write and stamps accepted bytes. */
export const inputController = {
  sendText, sendKeys, promptAgent, startAgent, liveRequest,
  attached, typeLiteral, coreInput, windowsInput, terminalCommand,
};
