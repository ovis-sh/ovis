import { HerdrError } from "../../herdr/client.ts";

export interface ClaudeChoice {
  readonly pid: number;
  readonly value: string;
  readonly selection: string;
}

// Empty is an observation too. Versioning the slot distinguishes A → B → A and empty → B → empty.
const observations = new Map<string, { version: number; choice: ClaudeChoice | null }>();

export function observeClaude(paneId: string) {
  const slot = observations.get(paneId) ?? { version: 0, choice: null };
  observations.set(paneId, slot);
  const started = slot.version;
  return (pid: number | undefined, value: string | null): ClaudeChoice | null => {
    const current = slot.choice;
    const same = current !== null && current.pid === pid && current.value === value;
    // Concurrent reads may discover the same single transition, never a later visit to it.
    if (observations.get(paneId) !== slot || (started !== slot.version && !(same && started + 1 === slot.version))) {
      throw new HerdrError("cancelled", "Claude selection changed during the foreground read");
    }
    if (same) return current;
    const choice = pid !== undefined && value ? { pid, value, selection: crypto.randomUUID() } : null;
    if (choice !== current) {
      slot.version++;
      slot.choice = choice;
    }
    return choice;
  };
}

export function claudeGeneration(paneId: string, value?: string): string | undefined {
  const current = observations.get(paneId)?.choice;
  return value === undefined || current?.value === value ? current?.selection : undefined;
}

export function forgetAbsentClaudePanes(panes: readonly { agent?: string | null; pane_id: string }[]): void {
  const live = new Set(panes.filter(pane => pane.agent === "claude").map(pane => pane.pane_id));
  for (const id of observations.keys()) if (!live.has(id)) observations.delete(id);
}
