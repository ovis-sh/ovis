import { useMemo, useRef, type ReactNode } from "react";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CollieNamesContext, worktreeNames, WorktreeWords, type CollieNames } from "../lib/collieWords.ts";
import { DETACHED, useMachineBranches } from "../lib/paneBranch.ts";

/** The names this pane's Chat can lead to a worktree by. `paneId`: a Collie's; null for every other pane, which has none. */
export function CollieNaming({ machineId, snapshot, paneId, beside, shown, open, children }: {
  machineId: string;
  snapshot: SessionSnapshot | null;
  paneId: string | null;
  beside: boolean;
  shown: string | null;
  open: (machineId: string, paneId: string, workspaceId: string) => void;
  children: ReactNode;
}) {
  const branches = useMachineBranches(machineId);
  const known = paneId === null || snapshot === null ? "" : JSON.stringify([...worktreeNames(snapshot, paneId, (id) => {
    const branch = branches?.get(id);
    return branch === undefined || branch === DETACHED ? null : branch;
  })].sort(([a], [b]) => a < b ? -1 : 1));
  const latest = useRef(open); latest.current = open;
  // the same object until a name, the pane beside or the window's room changes: a new one draws every reply again
  const names = useMemo((): CollieNames | null => paneId === null || known === "" ? null : {
    words: new WorktreeWords(new Map(JSON.parse(known) as [string, string][])), beside, shown,
    open: (workspaceId) => latest.current(machineId, paneId, workspaceId),
  }, [machineId, paneId, known, beside, shown]);
  return <CollieNamesContext.Provider value={names}>{children}</CollieNamesContext.Provider>;
}
