import { useSyncExternalStore } from "react";
import { all, fields, saved, TOOK, touch } from "../settings.ts";

/** What the old client writes down with whatever else somebody changes, in English: no choice of theirs. */
const REPLIES = '["continue","yes","no","commit and push","retry"]';
// a key of its own: `true` in the record was the old default, and only `false` was somebody's choice
const enter = saved("ovis:enter-sends");

/** What a person set in the old client that only a chat and what is written to an agent go by: it comes with them. */
export const chatSettings = {
  enterSends: typeof enter === "boolean" ? enter : all["enterSends"] === false ? false : !touch,
  longPaste: saved("ovis:composer-attach-long-paste") !== false,
  /** Texts one tap sends; null for ours. */
  get quickReplies() {
    const replies = all["quickReplies"];
    return Array.isArray(replies) && JSON.stringify(replies) !== REPLIES ? replies.filter((text): text is string => typeof text === "string" && text.trim() !== "") : null;
  },
  /** What the models thought is shown among their work, and opened at once. */
  get thinking() { return all["showThinking"] === true; },
  thoughtsOpen: saved("ovis:expand-thinking") === true,
  /** The pages that Claude put on the web are listed at the message box. */
  artifacts: saved("ovis:composer-artifacts") === true,
};

/** This device's own, which another window may change. */
let suggests = all["suggestionChip"] === true;
function hear(changed: () => void): () => void {
  const listens = new AbortController(), read = (): void => { suggests = fields(saved("ovis:settings"))["suggestionChip"] === true; changed(); };
  for (const event of ["storage", "pageshow", TOOK]) addEventListener(event, read, { signal: listens.signal });
  return () => listens.abort();
}
/** What stands over the message box, each only where somebody turned it on: the replies, on all devices, and what the agent suggests, on this one. It comes and goes while the page is open. */
export function useOffers(): { replies: boolean; suggests: boolean } {
  useSyncExternalStore(hear, () => JSON.stringify([suggests, all["showQuickReplies"], all["quickReplies"]]));
  return { replies: all["showQuickReplies"] === true, suggests };
}
