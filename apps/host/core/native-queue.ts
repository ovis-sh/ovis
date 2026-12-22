import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { inputRowState, screenFromAnsi } from "../../../packages/protocol/input-row.ts";
import { openCodeBounds, openCodeEditor } from "../../../packages/protocol/opencode-input.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { checkQueueEditor, type QueueAgent } from "../../../packages/protocol/submit.ts";
import { openCodeFlagVersion, openCodeInstalledVersion } from "../agents/opencode/opencode-service.ts";
import { opencodeSessionOnScreen } from "../agents/opencode/opencode.ts";
import { isCustomAgyStatusRow } from "../dialogs/agy.ts";
import { hermesInputLine } from "../dialogs/hermes.ts";
import { ompComposerPromptRow } from "../dialogs/omp.ts";
import { findLastIndex } from "../dialogs/shared.ts";
import { grokQueue } from "./grok-queue.ts";
import type { PendingContextRead } from "./pending-dispatch.ts";

const rule = /^─{10,}$/u;
const COPILOT_BUSY = /\bWorking +ctrl\+c interrupt\b/iu;
const COPILOT_IDLE = /\bInteractive\b.*\/ commands/u;
const AGY_STATUS = /^(?:esc to cancel|\? for shortcuts|Press up to edit queued messages)\b/iu;

function promptBetweenRules(rows: string[], mark: "❯" | ">"): string | null {
  const bottom = rows.length - 2;
  if (!rule.test(rows[bottom] ?? "")) return null;
  const top = findLastIndex(rows, (line, i) => i < bottom && rule.test(line));
  if (top < 0 || !rows[top + 1]?.trimStart().startsWith(mark)) return null;
  return rows.slice(top + 1, bottom).join("\n").trim().slice(1).trim();
}

/** herdr can report idle while Copilot 1.0.127 offers to enqueue the pasted message. */
export function copilotAfterPaste(screen: string): "idle" | "working" | "waiting" | null {
  const rows = screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  const footer = rows.at(-1) ?? "";
  if (COPILOT_IDLE.test(footer)) return "idle";
  if (!COPILOT_BUSY.test(footer)) return null;
  const text = promptBetweenRules(rows, "❯");
  if (text === "") return "waiting";
  return text && /\bctrl\+(?:enter|q) enqueue\b/iu.test(footer) ? "working" : null;
}

export function queuePane(pane: HerdrPane, agent: string | null, screen: string): HerdrPane {
  if (!isAgentAtRest(pane.agent_status)) return pane;
  return queueEditorWorking(agent, screen) ? { ...pane, agent_status: "working" } : pane;
}

function queueEditorWorking(agent: string | null, screen: string): boolean {
  if (!checkQueueEditor(agent)) return false;
  const rows = screen.trimEnd().split(/\r?\n/u);
  if (agent === "copilot") return COPILOT_BUSY.test(rows.at(-1) ?? "");
  if (agent === "hermes") return /^☤ /u.test(rows[hermesInputLine(rows)] ?? "");
  const editor = findLastIndex(rows, row => /^╰─(?: |$)/u.test(row));
  return editor >= 2 && /^\s*⎋ \S/u.test(rows[editor - 2]!) && /^\s*[\u2801-\u28ff] \S+ > .+▶/u.test(rows[editor - 1]!);
}

export function nativeQueueInput(agent: QueueAgent, context: PendingContextRead, openCodeStateDir?: string): "ready" | "enter" | "draft" | "unknown" {
  const { pane, screen } = context;
  if (agent === "claude" || agent === "codex") return "ready";
  const rows = screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  if (agent === "agy" && AGY_STATUS.test(rows.at(-2)?.trim() ?? "") && isCustomAgyStatusRow(rows.at(-1) ?? "")) rows.pop();
  const last = rows.at(-1)?.trim() ?? "";
  switch (agent) {
    case "pi": {
      const lower = findLastIndex(rows, line => rule.test(line));
      if (lower >= 2 && rows.length - lower <= 4 && /^── [\u2800-\u28FF] .+ ─+$/u.test(rows[lower - 2]!)) {
        return rows[lower - 1] === "" ? "ready" : "draft";
      }
      return inputRowState("pi", screenFromAnsi(screen)) === "ready" ? "ready" : "unknown";
    }
    case "omp":
      if (ompComposerPromptRow(rows.map(line => line.trim()), rows) !== null) return "ready";
      return /^ ?π > .*▶/u.test(rows.at(-2) ?? "") && /^╰─ +⇧⇥ to change thinking effort$/u.test(last) ? "ready" : "unknown";
    case "hermes": {
      const prompt = rows[hermesInputLine(rows)] ?? "";
      if (/^☤ (?:❯ )?type to queue a message for after this turn$/iu.test(prompt)) return "enter";
      return /^☤ (?:❯ )?type to (?:redirect|steer) this turn · Tab queues\b/iu.test(prompt) ? "ready" : "unknown";
    }
    case "gemini": {
      const prompt = findLastIndex(rows, line => /^\s*>(?: |$)/u.test(line));
      if (prompt < 1 || rows.length - prompt > 5) return "unknown";
      const framed = /^▄{10,}$/u.test(rows[prompt - 1]!) && /^▀{10,}$/u.test(rows[prompt + 1] ?? "");
      if (!framed && !rows.slice(prompt + 1).some(line => /\bworkspace .*\/model/u.test(line))) return "unknown";
      return /^\s*>(?:\s+Type your message(?: or @path\/to\/file)?)?$/u.test(rows[prompt]!) ? "ready" : "draft";
    }
    case "grok": {
      const queue = grokQueue(screen);
      if (!queue) return "unknown";
      if (queue.mode === "minimal") {
        if (rows.at(-2)?.startsWith("❯ ")) return "draft";
        return queue.responding && rows.at(-2) === "❯" ? "ready" : "unknown";
      }
      const state = inputRowState("grok", screenFromAnsi(screen));
      return state === "ready" || state === "draft" ? state : "unknown";
    }
    case "copilot":
    case "agy": {
      const known = agent === "copilot" ? COPILOT_BUSY.test(last) || COPILOT_IDLE.test(last) : AGY_STATUS.test(last);
      if (!known) return "unknown";
      const text = promptBetweenRules(rows, agent === "copilot" ? "❯" : ">");
      return text === null ? "unknown" : text ? "draft" : "ready";
    }
    case "opencode": {
      const editor = openCodeEditor(rows);
      if (!editor?.model.includes(" · ") || !/\bctrl\+p commands\b/u.test(last)) return "unknown";
      if (editor.state !== "empty") return "draft";
      const argv = context.processes?.foreground_processes?.find(entry => entry.pid === context.identity.processPid)?.argv;
      const v2 = openCodeFlagVersion(argv) === "2" || openCodeInstalledVersion(openCodeStateDir)?.startsWith("2.");
      return v2 && opencodeSessionOnScreen(pane) !== null && /\besc interrupt\b/u.test(last) ? "ready" : "unknown";
    }
  }
}

/** An agent's own input box on a live screen: its text rows, and whether the box can hold more than these last rows. */
type DrawnBox = { rows: string[]; cut: boolean };

/** Pi's box: a rule, or its working row, over the text (with the rows out of sight counted in it), and a rule under it. */
const PI_BOX_TOP = /^(?:── [\u2800-\u28ff] .+ ─+|─{10,}|─+ ↑ \d+ more ─+)$/u;
const PI_BOX_CUT = / ↑ \d+ more ─+$/u;
const OMP_BOX_TOP = /^ ?(?:π|[\u2800-\u28ff] \S+) > .+▶/u;
const OMP_EMPTY_HINT = /^\s*⇧⇥ to change thinking effort$/u;
/** omp, OpenCode and Copilot show the end of a tall box with no sign of the rows above it; a lower box shows all its text. */
const TALL_BOX_ROWS = 4;

/**
 * The box of each agent that queues with a key of its own, in the style it draws by default (recorded: Pi 1.4.0, omp
 * 18.14.0, OpenCode 2.2.2; Copilot 1.0.127). None: another style, or something drawn over the box or under it. Several:
 * a row of the text can look like the box's own edge, so every such row counts as one.
 */
const QUEUE_BOXES: Readonly<Record<string, (rows: string[]) => DrawnBox[]>> = {
  pi: (rows) => {
    const lower = findLastIndex(rows, line => rule.test(line));
    if (rows.length - lower > 4) return [];
    return rows.slice(0, Math.max(lower, 0)).flatMap((line, top) => PI_BOX_TOP.test(line) ? [{ rows: rows.slice(top + 1, lower), cut: PI_BOX_CUT.test(line) }] : []);
  },
  omp: (rows) => {
    const prompt = findLastIndex(rows, line => /^╰─(?: |$)/u.test(line));
    if (prompt < 1 || !OMP_BOX_TOP.test(rows[prompt - 1]!)) return [];
    const text = [rows[prompt]!.slice(2), ...rows.slice(prompt + 1)];
    return [{ rows: text.length === 1 && OMP_EMPTY_HINT.test(text[0]!) ? [] : text, cut: text.length >= TALL_BOX_ROWS }];
  },
  opencode: (rows) => {
    const box = openCodeBounds(rows);
    // under the box is one row, its status
    if (!box || rows.length - box.end > 2) return [];
    const text = rows.slice(box.start, box.end - 2).map(row => row.replace(/^\s*┃/u, ""));
    return [{ rows: text, cut: text.filter(row => row !== "").length >= TALL_BOX_ROWS }];
  },
  copilot: (rows) => {
    const lower = rows.length - 2;
    if (!rule.test(rows[lower] ?? "")) return [];
    return rows.slice(0, lower).flatMap((line, top) => rule.test(line) && rows[top + 1]!.trimStart().startsWith("❯")
      ? [{ rows: [rows[top + 1]!.trimStart().slice(1), ...rows.slice(top + 2, lower)], cut: lower - top > TALL_BOX_ROWS }] : []);
  },
};

const queueBoxes = (agent: string | null, screen: string): DrawnBox[] =>
  (agent !== null && Object.hasOwn(QUEUE_BOXES, agent) ? QUEUE_BOXES[agent] : undefined)?.(screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd())) ?? [];

/** A paste too long to show, as each agent names it: the box was empty before our paste, so it can only stand for ours. */
const PASTE_NAMED = /^(?:\[paste#\d+(?:,?[+-]?\d+(?:lines|chars))?\]|\[Pasted~\d+lines\]|(?:📄|[\ue000-\uf8ff]|[\u{f0000}-\u{ffffd}])#\d+)$/iu;
/** Compared without blanks: where an agent breaks its rows and what it draws for a tab are its own. */
const inkOf = (text: string): string => text.normalize("NFC").replace(/[\s\p{Cc}\p{Cf}\ufe0e\ufe0f]/gu, "");

export const queueBoxEmpty = (agent: string | null, screen: string): boolean =>
  queueBoxes(agent, screen).some(({ rows }) => inkOf(rows.join("")) === "");

/**
 * Whether the box holds `sent`, our paste, and nothing else. Of a box taller than its room only the last rows show: a
 * change above them is not seen, one at its end is.
 */
export function queueBoxHolds(agent: string | null, screen: string, sent: string): boolean {
  const ours = inkOf(sent);
  return queueBoxes(agent, screen).some(({ rows, cut }) => {
    const shown = inkOf(rows.join(""));
    return shown === ours || PASTE_NAMED.test(shown) || (cut && shown !== "" && ours.endsWith(shown));
  });
}
