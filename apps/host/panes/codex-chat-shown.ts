import { remember } from "../platform/remember.ts";

/** Codex's main conversation or the side chat opened from it: one terminal, a box for each, and the keys go to one of them. */
export type CodexChat = "main" | "side";

/** Chat reads its page again every 10 s at the latest, so an older answer is on nobody's screen. */
const SHOWN_MS = 30_000;
const shown = new Map<string, { terminal: string; chat: CodexChat; at: number }>();

/** Which of the two the newest page read for this pane was, or null when it showed neither. */
export function noteCodexChat(paneId: string, terminal: string, chat: CodexChat | null): void {
  if (chat === null) shown.delete(paneId);
  else remember(shown, paneId, { terminal, chat, at: Date.now() }, 128);
}

/** The one a message written now is meant for; undefined where no recent page says. */
export function codexChatShown(paneId: string, terminal: string): CodexChat | undefined {
  const last = shown.get(paneId);
  return last?.terminal === terminal && Date.now() - last.at <= SHOWN_MS ? last.chat : undefined;
}
