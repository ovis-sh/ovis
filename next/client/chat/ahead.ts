import { kept } from "../kept.ts";
import { within } from "../outbox.ts";
import { fetch } from "../way.ts";
import type { Kept } from "./reader.ts";

/** What was asked for before what reads and draws a chat is here: `told` by the PC, and `kept` on the device. */
interface Ahead { told: Promise<unknown>; kept: Promise<Kept | undefined> }
/** By the address of the chat. */
const asked = new Map<string, Ahead>();
export const chatAt = (address: string, pane: string): string => `${address}/v1/panes/${encodeURIComponent(pane)}/chat`;
/** The key the device keeps it under. */
export const keptAs = (address: string, pane: string): string => `chat:${address}|${pane}`;

/** The page opens at this chat: its newest entries come beside the page's own parts and not after them. So does what the device kept of it, which is drawn first: asked for only once the chat stands, it would wait for all that the page draws meanwhile. */
export function askAhead(address: string, pane: string): void {
  const at = chatAt(address, pane);
  asked.set(at, {
    told: fetch(at, { signal: within(20_000) }).then((answer) => answer.ok ? answer.json() : null).catch(() => null),
    kept: kept<Kept>(keptAs(address, pane)).catch(() => undefined),
  });
}
/** What was asked for ahead, once. */
export function askedAhead(at: string): Ahead | undefined {
  const answer = asked.get(at);
  asked.delete(at);
  return answer;
}
