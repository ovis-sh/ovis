import { all, saved, touch } from "../settings.ts";

/** What the old client writes down with whatever else somebody changes, in English: no choice of theirs. */
const REPLIES = '["continue","yes","no","commit and push","retry"]';
// a key of its own: `true` in the record was the old default, and only `false` was somebody's choice
const enter = saved("ovis:enter-sends");

/** What a person set in the old client that only a chat and what is written to an agent go by: it comes with them. */
export const chatSettings = {
  enterSends: typeof enter === "boolean" ? enter : all["enterSends"] === false ? false : !touch,
  longPaste: saved("ovis:composer-attach-long-paste") !== false,
  /** Texts one tap sends. Shown to everybody: the record's `false` is the old default, no choice to respect. */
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
