import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { submitNote, type DraftRefusal } from "../lib/compose.ts";
import type { ComposerNote } from "./ComposerAttachments.tsx";

/**
 * The PC's refusal of a message while the agent waits for an answer goes once the agent is at rest again, wherever it was
 * answered: Send works again, and the message stays in the box. Not at `working`: the PC reads a pane so also under a
 * question it can make no card of, and still refuses there. Any other note stays, and a status that is not known (yet, or
 * `unknown`) says nothing. The function returned is told each send's answer.
 */
export function useBlockedNote(agentStatus: AgentStatus | undefined, cardOpen: boolean, setNote: Dispatch<SetStateAction<ComposerNote | null>>): (result: boolean | string | DraftRefusal) => void {
  const note = useRef<string | null>(null);
  /** the agent waited or worked since it was last at rest */
  const busy = useRef(false);
  useEffect(() => {
    if (cardOpen || agentStatus === "blocked" || agentStatus === "working") busy.current = true;
    if (cardOpen || !busy.current || !isAgentAtRest(agentStatus)) return;
    busy.current = false;
    const kept = note.current;
    note.current = null;
    if (kept !== null) setNote((current) => current === kept ? null : current);
  }, [agentStatus, cardOpen, setNote]);
  return useCallback((result) => { if (result === submitNote("agent_blocked", "")) note.current = result; }, []);
}
