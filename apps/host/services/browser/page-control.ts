/** An agent's control of a page as this server keeps it (browser-control.ts), and what is known by that. Whose turn it is there page-turns.ts says. */
import { createHash, timingSafeEqual } from "node:crypto";
import type { AgentAction, BrowserControl, ControlAction } from "../../../../packages/protocol/browser-control.ts";
import type { AgentCdp, CdpSocket } from "./agent-cdp.ts";
import type { Saw } from "./agent-does.ts";
import type { ControlledPage, PageView } from "./controlled-page.ts";
import type { InPane } from "./in-pane.ts";
import type { GoingAct, PageActs } from "./page-acts.ts";
import type { Asked } from "./page-beside.ts";

export interface Control extends InPane {
  readonly panelId: string;
  /** an empty profile of its own instead of the agent profile */
  readonly fresh: boolean;
  /** the person's own Chrome that it is in, if it is, and the tab of theirs that it began as a copy of */
  readonly own: string | undefined;
  readonly of?: string | undefined;
  /** another one at each start of an agent; null while none drives it: a person opened it, or its agent is done with it (browser.end) */
  keyHash: Buffer | null;
  /** the address a person opened the page at, or took it at where no agent had it; null for one that is an agent's */
  opened: string | null;
  /** whether the panels name it: not a page that a person opened, before agents may have it too */
  listed: boolean;
  startedAt: number;
  /** the how manieth it was here, by which they stand side by side */
  readonly nth: number;
  /** when a person chose it last among those beside its pane, by a count: 0 where they did not */
  chosen: number;
  page: ControlledPage | null;
  /** the size of the window that shows it, for as long as one does */
  window: PageView | null;
  /** how large the page was in the agent's last screenshot, by which it clicks, and the window in front of it that this was of */
  seen: Saw;
  holder: BrowserControl["holder"];
  /** when the person's hold ends by itself: Infinity for a page that waits for their word */
  personUntil: number;
  /** They have it only because they do something there, and it goes back once they leave it alone. Meanwhile it is theirs as one that they took is. */
  inUse: boolean;
  /** what the page asked already as they began that: whatever else it asks it asks them, and is theirs until they have answered */
  askedBefore: readonly (string | undefined)[];
  /** they have said something to the agent that handed it over, and done nothing there since: it has the page again as soon as it comes for it */
  told: boolean;
  /** so many things they have done there, and of how many its agent knows: those that it has looked at since, or was told of */
  deeds: number;
  known: number;
  /** the `turn` with which they began to use it last */
  usedAt: number;
  /** when they will have left it alone, by what they did there last, also where it waits for their word */
  leftAt: number;
  /** so many times it went back to its agent: what they did there before that is over */
  returns: number;
  /** so many calls of its agent wait until they have left it alone */
  waiting: number;
  /** the change with which it became theirs: the last one its agent hears of until it has the page back */
  heldAt: number;
  lastAction: ControlAction | null;
  /** so many looks in a row have found nobody who uses the page, nor has anybody asked for it or done something there since */
  unused: number;
  /** whether the person was called for a page that is handed over: not yet, where the kept roster does not show its agent (`askedBy`) */
  called: boolean;
  /** the page's actions in turn: each one starts once the one before it has ended */
  lane: Promise<unknown>;
  /** the last input an agent's action sent to the page, until Chrome has handed it over */
  sent: Promise<unknown>;
  /** counts the person's takes and inputs: an agent action admitted before one of them sends and tells nothing after it */
  turn: number;
  /** the agent's action running now, which the person's input stops waiting for (a slow page load) */
  inflight: AbortController | null;
  /** what its agent has done there, for whoever is shown the page, and what of that goes on */
  readonly acts: PageActs;
  going: GoingAct | null;
  /** the one that `lastAction` is of, where that is the agent's */
  lastAct: Pick<GoingAct, "secret" | "at"> | null;
  ended: boolean;
  /** why this control ended, kept on the object for calls that were waiting while a replacement started */
  endedReason: string | null;
  release: ReturnType<typeof setTimeout> | undefined;
  /** the agent's own DevTools Protocol connections to the page (agent-cdp.ts), closed with the control */
  readonly cdp: Map<CdpSocket, AgentCdp>;
}

export const hashOf = (key: string): Buffer => createHash("sha256").update(key).digest();
/**
 * Whether the agent that is in a pane by now goes on in the page as it is. Any does in one that is a person's. In one that an
 * agent left open only that one does, and in the same conversation: another gets nothing of what it wrote there.
 */
export const goesOn = ({ opened, keyHash, fresh, conversation }: Control, now: InPane): boolean =>
  opened !== null || (keyHash === null && !fresh && conversation !== null && conversation === now.conversation);
/** What was last done to the page, as anybody is told of it: of a secret field only that something was. */
export const lastOf = ({ lastAction, lastAct }: Control): ControlAction | null =>
  lastAction?.by === "agent" && lastAction.kind !== "hand-over" && lastAct?.secret ? { by: "agent", kind: lastAction.kind, at: lastAct.at } : lastAction;
export const isKeyOf = ({ keyHash }: Control, key: string): boolean => keyHash !== null && timingSafeEqual(hashOf(key), keyHash);
/** Whether a person has the page, and not only for the moment, as by an input of today's panel: it ends for nothing but them, or its browser. */
export const taken = ({ personUntil, inUse }: Control): boolean => inUse || personUntil === Infinity;
/** Why its agent handed the page over and when, for as long as the person has it: one they took themselves has no reason. */
export const asked = ({ lastAction }: Control): Asked | undefined => lastAction?.kind === "hand-over" ? { at: lastAction.at, reason: lastAction.reason ?? "" } : undefined;
/** What an agent does there to learn what is there: that waits for a person who uses the page, and nobody has to do it twice. Anything else is for a page that it knows. */
export const LOOKS: ReadonlySet<AgentAction["kind"]> = new Set(["read", "screenshot", "wait", "collect"]);
