import { useState } from "react";
import { launchCapabilities, launchDefaults, type LaunchDefaultSettings, type LaunchSelection } from "./agentLaunchMode.ts";

type Draft = { kind: string } & Partial<LaunchSelection>;

/** Only edits belong in state. Untouched fields continue to follow Settings while a dialog is open. */
export function useLaunchAgent(initial: () => string, settings: LaunchDefaultSettings) {
  const [draft, setDraft] = useState<Draft>(() => ({ kind: initial() }));
  const { kind, ...edits } = draft;
  const selection = { ...launchDefaults(kind, settings), ...edits };

  const reset = (agent: string) => setDraft({ kind: agent });
  const change = (patch: Partial<LaunchSelection>) => setDraft((current) => current.kind === kind ? { ...current, ...patch } : current);
  function switchTo(current: Draft, next: string): Draft {
    if (next === current.kind) return current;
    // Keep an explicit level only when the next agent accepts it and has no saved preference.
    const effort = current.effort;
    // dsh-tui persists this beyond Ovis. Only an explicit choice on its own row may set it.
    if (effort && next !== "dsh-tui" && launchCapabilities(next).efforts.includes(effort) && !launchDefaults(next, settings).effort) {
      return { kind: next, effort };
    }
    return { kind: next };
  }
  const pick = (next: string) => setDraft((current) => switchTo(current, next));
  const keepAvailable = (agents: readonly { kind: string }[], fallback = "") => setDraft((current) => {
    if (!current.kind || agents.some((agent) => agent.kind === current.kind)) return current;
    return switchTo(current, agents.some((agent) => agent.kind === fallback) ? fallback : "");
  });
  return { kind, selection, reset, pick, change, keepAvailable };
}
