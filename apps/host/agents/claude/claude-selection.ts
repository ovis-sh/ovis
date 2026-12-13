import { OVIS_CLAUDE_SOURCE } from "../../../../packages/protocol/live-session.ts";
import type { AgentSessionInfo, PaneInfo } from "../../../../packages/protocol/runtime-api.ts";
import { HerdrError, paneGet } from "../../herdr/client.ts";
import { claudeForegroundSession } from "./claude-sessions.ts";
import { claudeProcesses } from "./transcript-claude.ts";

interface Choice {
  readonly pid: number;
  readonly value: string;
  readonly selection: string;
}

// Empty is an observation too: an older read must notice empty → B → empty.
const choices = new Map<string, { readonly choice: Choice | null }>();

/** Hooks and runtime reads share one generation. A late read cannot undo a newer observed switch. */
export async function foregroundChoice(paneId: string): Promise<Choice | null> {
  const before = choices.get(paneId) ?? { choice: null };
  choices.set(paneId, before);
  const front = await claudeProcesses(paneId);
  const only = front.length === 1 ? front[0] : undefined;
  const value = only ? await claudeForegroundSession(front) : null;
  const current = choices.get(paneId);
  if (current?.choice && current.choice.pid === only?.pid && current.choice.value === value) return current.choice;
  if (current !== before) throw new HerdrError("cancelled", "Claude selection changed during the foreground read");
  if (!only || !value) {
    if (before.choice) choices.set(paneId, { choice: null });
    return null;
  }
  const choice = { pid: only.pid, value, selection: crypto.randomUUID() };
  choices.set(paneId, { choice });
  return choice;
}

export function claudeGeneration(paneId: string): string | undefined {
  return choices.get(paneId)?.choice?.selection;
}

export async function selectedPane(paneId: string): Promise<PaneInfo> {
  return selectedClaudePane(await paneGet(paneId));
}

export function claudeSelectionCurrent(pane: Pick<PaneInfo, "pane_id" | "agent_session">): boolean {
  const session = pane.agent_session;
  if (session?.source !== OVIS_CLAUDE_SOURCE) return true;
  const current = choices.get(pane.pane_id)?.choice;
  return current?.value === session.value && current.selection === session.selection;
}

export async function selectedClaudePane(pane: PaneInfo): Promise<PaneInfo> {
  if (pane.agent !== "claude" || process.env["OVIS_HC_MACHINE"]) return pane;
  const current = await foregroundChoice(pane.pane_id);
  if (!current) return pane;
  const { value, selection } = current;
  const session: AgentSessionInfo = { agent: "claude", kind: "id", source: OVIS_CLAUDE_SOURCE, value, selection };
  return { ...pane, agent_session: session };
}

export function forgetAbsentClaudePanes(panes: readonly PaneInfo[]): void {
  const live = new Set(panes.filter(pane => pane.agent === "claude").map(pane => pane.pane_id));
  for (const id of choices.keys()) if (!live.has(id)) choices.delete(id);
}
