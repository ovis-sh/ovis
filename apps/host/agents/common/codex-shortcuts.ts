/** Codex right-aligns the /goal state and any warnings beside the shortcuts. */
const GOAL_TIME = /(?:\d+[sm]|\d+h(?: \d+m)?|\d+d \d+h \d+m)/.source;
const TOKEN_COUNT = /\d+(?:\.\d{1,2})?[KMBT]?/.source;
const GOAL_STATE = [
  `Pursuing goal(?: \\((?:${GOAL_TIME}|${TOKEN_COUNT} / ${TOKEN_COUNT})\\))?`,
  `Goal achieved(?: \\((?:${GOAL_TIME}|${TOKEN_COUNT} tokens)\\))?`,
  `Goal unmet \\(${TOKEN_COUNT} / ${TOKEN_COUNT} tokens\\)`,
  /Goal (?:paused|stalled|hit usage limits) \(\/goal resume\)/.source,
  "Goal abandoned",
  /∞ Persistent(?: \((?:\d+h )?(?:\d+m )?\d+s\))?|∞ Sleeping/.source,
].join("|");
const GOAL_WARNING = /⚠ (?:1 warning|(?:[2-9]|[1-9]\d+) warnings) · f2 to view/.source;
export const CODEX_SHORTCUTS = new RegExp(
  /^← for agents(?: · (?:\? for shortcuts|esc to interrupt))?(?: · (?:\^|ctrl\+)\/ for side)?/.source +
  `(?:\\s+⚠ .*|\\s{2,}(?:${GOAL_STATE})(?: · ${GOAL_WARNING})?)?$`,
);
