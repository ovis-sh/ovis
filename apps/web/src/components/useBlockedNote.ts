import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { submitNote, type DraftRefusal } from "../lib/compose.ts";
import type { ComposerNote } from "./ComposerAttachments.tsx";

/**
 * The PC's refusal of a message while the agent waits for an answer goes once the agent waits no more, wherever it was
 * answered: Send works again, and the message stays in the box. Any other note stays, and a status that is not known (yet,
 * or `unknown`) says nothing about the wait. The function returned is told each send's answer.
 */
export function useBlockedNote(agentStatus: AgentStatus | undefined, cardOpen: boolean, setNote: Dispatch<SetStateAction<ComposerNote | null>>): (result: boolean | string | DraftRefusal) => void {
  const note = useRef<string | null>(null);
  const waits = agentStatus === "blocked" || cardOpen ? true : agentStatus === undefined || agentStatus === "unknown" ? null : false;
  const waited = useRef(waits);
  useEffect(() => {
    if (waits === null) return;
    const answered = !waits && (waited.current === true || agentStatus === "working");
    waited.current = waits;
    const kept = note.current;
    if (!answered || kept === null) return;
    note.current = null;
    setNote((current) => current === kept ? null : current);
  }, [waits, agentStatus, setNote]);
  return useCallback((result) => { if (result === submitNote("agent_blocked", "")) note.current = result; }, []);
}
