import { displayWidth } from "../../../packages/protocol/secret-prompt.ts";
import { cleanLine, isDivider } from "./shared.ts";

/**
 * The line of keys Claude Code ends a dialog with, read as what each key does, in any order and in any words: Claude
 * turned `Esc to cancel · Tab to amend` into `tab to amend · esc to cancel`, and `Enter to set as default · s to use
 * this session only · Esc to cancel` into `↑/↓ to navigate · s to use this session only · enter to save · esc to
 * cancel`, and every reader that went by the old line took an open dialog for none (2.1.353).
 *
 * A line counts only when all of it is such hints, parted by ` · `, each a key and what it does (`esc to cancel`,
 * `s for this session only`, `ctrl+x ctrl+k twice to stop background agents`). So no line of text that names a key
 * counts, no line that quotes one, and not Claude's own footer (`⏸ manual mode on · ? for shortcuts`).
 */
export interface ClaudeKeys {
  /** the first and the last of the lines a narrow pane wraps the hints on */
  readonly start: number;
  readonly end: number;
  /** what a key does, both in lower case and without spaces: `esc` → `cancel`, `s` → `usethissessiononly` */
  readonly does: ReadonlyMap<string, string>;
}

/** lines the hints are read over at most: a phone-width pane wraps the model list's over seven (#542) */
const SPAN = 16;

// Read with the spaces out, as a narrow pane also breaks the line inside a word.
const CHORD = String.raw`(?:(?:ctrl|shift|alt|opt|option|cmd|meta|fn)\+)+(?:[a-z0-9]|enter|tab|space|esc|[↑↓←→])`;
const NAMED = "esc|escape|enter|return|tab|space|backspace|arrowkeys|pgup|pgdn|[↑↓←→↵⏎]";
const HINT_RE = new RegExp(String.raw`^((?:${CHORD}|${NAMED})(?:\/?(?:${CHORD}|${NAMED}))*|[a-z])(?:twice)?(?:to|for)(\p{L}(?:[\p{L}\p{N}'’/+-]|\.(?=\p{L}))*)$`, "u");

function keysOf(text: string, also?: RegExp): Map<string, string> | null {
  const does = new Map<string, string>();
  for (const part of text.replace(/\s+/g, "").toLowerCase().split("·")) {
    if (also?.test(part)) continue;
    const hint = HINT_RE.exec(part);
    if (!hint) return null;
    does.set(hint[1]!, hint[2]!);
  }
  return does;
}

/** columns a dialog's rows may stand in from the pane's edges: text that filled a line is up to this much short of the widest */
const INDENT = 4;

/**
 * Whether the pane's width broke the line at `index`: the next word had no room on it. Output under a dialog that was
 * answered starts a line of its own, and must not be read as more of the dialog's hints.
 */
function wraps(lines: string[], index: number, screen: string[]): boolean {
  const next = cleanLine(lines[index + 1]!).split(" ", 1)[0]!;
  const room = displayWidth(cleanLine(lines[index]!)) + 1 + displayWidth(next) + INDENT;
  return !screen.some((line) => line.length * 2 >= room && displayWidth(cleanLine(line)) >= room);
}

/**
 * The hints that end at `end`, the last line itself unless told otherwise; null where that line is none, or not all of it.
 * `also`: what may stand between them besides a hint, in lower case and without spaces. `screen`: all its lines, which
 * tell how wide the pane is, where `lines` leave some of them out.
 */
export function claudeKeys(lines: string[], end = lines.length - 1, { also, screen = lines }: { also?: RegExp; screen?: string[] } = {}): ClaudeKeys | null {
  let found: ClaudeKeys | null = null;
  let text = "";
  let checked = end;
  for (let start = end; start >= Math.max(0, end - SPAN + 1); start -= 1) {
    if (!cleanLine(lines[start]!) || isDivider(lines[start]!)) break;
    // whole already: a line above belongs to it only where a ` · ` stands at the break, not another hint of the dialog's
    // over it (the model list's `←/→ to adjust`)
    if (found?.start === start + 1 && !cleanLine(lines[start]!).endsWith("·") && !cleanLine(lines[start + 1]!).startsWith("·")) break;
    text = cleanLine(lines[start]!) + text;
    const does = keysOf(text, also);
    if (!does?.size) continue;
    // a break the width does not explain is one only before the words Claude's hints have always ended in
    if (!/esc\s*to\s*cancel$/i.test(text)) for (; checked > start; checked -= 1) if (!wraps(lines, checked - 1, screen)) return found;
    found = { start, end, does };
  }
  return found;
}

/** The last hints on the screen `ask` takes, wherever they stand: whether they end the screen is for live.ts to say. */
export function lastClaudeKeys(lines: string[], ask: (keys: ClaudeKeys) => boolean): ClaudeKeys | null {
  // every dialog names Esc: only the lines its hints can end at are looked at, as this runs on every read of a screen
  const text = lines.map((line) => line.replace(/\s+/g, "").toLowerCase());
  for (let end = lines.length - 1; end >= 0; end -= 1) {
    if (!text[end] || !text.slice(Math.max(0, end - SPAN + 1), end + 1).join("").includes("escto")) continue;
    const keys = claudeKeys(lines, end);
    if (keys && ask(keys)) return keys;
  }
  return null;
}

/** Hints of a dialog: Esc leaves it. While Claude works, its footer's Esc interrupts the turn, and that is no dialog. */
export const leaves = (keys: ClaudeKeys | null): keys is ClaudeKeys => {
  const way = keys?.does.get("esc");
  return way !== undefined && !way.startsWith("interrupt");
};

/** Hints of a menu whose Enter picks the row under the cursor and nothing more. */
export const confirms = (keys: ClaudeKeys | null): keys is ClaudeKeys => leaves(keys) && keys.does.get("enter") === "confirm";

/** Hints of a question's panel: Enter or Space answers it. Only its `Ask` header tells it from other menus. */
export const asks = (keys: ClaudeKeys | null): keys is ClaudeKeys => leaves(keys) && (keys.does.has("enter") || keys.does.has("space"));

/** Hints of the `/effort` slider: ←/→ move it, and Enter saves the level for new sessions, drawn with `s` or without. */
export const slides = (keys: ClaudeKeys | null): keys is ClaudeKeys => leaves(keys) && keys.does.has("enter") && keys.does.get("←/→") === "adjust";

/** `s` keeps a pick to this session, where Enter would save it as the default for new ones. */
export const keepsToSession = (keys: ClaudeKeys | null): keys is ClaudeKeys =>
  leaves(keys) && keys.does.has("enter") && /^(?:use)?thissession/.test(keys.does.get("s") ?? "");

/** The plan's own footer, `ctrl+g to edit in Vim · …/plans/quiet-otter.md · esc to cancel`: its keys and the plan's file. */
export const plans = (lines: string[], screen: string[]): boolean => {
  const keys = claudeKeys(lines, lines.length - 1, { also: /^(?:…|~|\/|\\|[a-z]:).*\.md$/u, screen });
  return leaves(keys) && /^edit/.test(keys.does.get("ctrl+g") ?? "");
};

/** What Claude draws between a dialog's answers and its hints when the dialog is taller than the pane: `↑ 45 more lines`. */
export const CLAUDE_MORE_LINES_RE = /^↑ \d+ more lines?$/;
