import { useSyncExternalStore } from "react";
import { all, fields, said, saved, TOOK, touch } from "../settings.ts";

/** What the old client writes down with whatever else somebody changes, in English: no choice of theirs. */
const REPLIES = '["continue","yes","no","commit and push","retry"]';
// a key of its own: `true` in the record was the old default, and only `false` was somebody's choice
const enter = (): unknown => saved("ovis:enter-sends");

/** What a person set in the old client that only a chat and what is written to an agent go by: it comes with them. */
export const chatSettings = {
  get enterSends() { const kept = enter(); return typeof kept === "boolean" ? kept : all["enterSends"] === false ? false : !touch; },
  get longPaste() { return saved("ovis:composer-attach-long-paste") !== false; },
  /** Over the message box stands nothing until somebody turned it on: the replies for all their devices, what the agent suggests for this one, where there is no Tab key to take it with. */
  get showsReplies() { return all["showQuickReplies"] === true; },
  get suggests() { return touch && all["suggestionChip"] === true; },
  /** Texts one tap sends; null for ours. */
  get quickReplies() {
    const replies = all["quickReplies"];
    return Array.isArray(replies) && JSON.stringify(replies) !== REPLIES ? replies.filter((text): text is string => typeof text === "string" && text.trim() !== "") : null;
  },
  /** What the models thought is shown among their work, and opened at once. */
  get thinking() { return all["showThinking"] === true; },
  get thoughtsOpen() { return saved("ovis:expand-thinking") === true; },
  /** The pages that Claude put on the web are listed at the message box. */
  get artifacts() { return saved("ovis:composer-artifacts") === true; },
};

/** What says which buttons stand over the message box. */
const OFFERS = ["suggestionChip", "showQuickReplies", "quickReplies"];
/** They may change in another window of this device, or while no box is there to hear of it. What the PC says goes first. */
function read(): void {
  const kept = fields(saved("ovis:settings"));
  for (const name of OFFERS) if (name in kept && !(name in said.byPc)) all[name] = kept[name];
}
function hear(changed: () => void): () => void {
  const again = (): void => { read(); changed(); }, events = ["storage", "pageshow", TOOK];
  read();
  for (const event of events) addEventListener(event, again);
  return () => { for (const event of events) removeEventListener(event, again); };
}
/** Draws anew when they come or go, or are others, while the page is open. */
export function useOffers(): void { useSyncExternalStore(hear, () => JSON.stringify(OFFERS.map((name) => all[name]))); }
