import { useEffect, useState } from "react";
import type { Changes, Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { changesOf } from "./files.ts";

/** What changed in the pane's repository, looked at anew when a turn ends and now and then during one. Null until it is known. */
export function useChanges(pc: PcView | undefined, pane: Pane | undefined, branch: boolean): Changes | { why: string } | null {
  const of = `${pc?.address}|${pane?.id}|${pane?.folder}|${branch}`, [found, setFound] = useState<{ of: string; changes: Changes | { why: string } } | null>(null);
  useEffect(() => {
    if (!pc || !pane) return;
    const stop = new AbortController(), { signal } = stop;
    let timer: ReturnType<typeof setTimeout>;
    // the next one waits for this one, as a large repository may take longer than the time between them
    const look = async (again = true): Promise<void> => {
      if (!again || !document.hidden) try {
        const changes = await changesOf(pc.address, pane.id, branch, signal);
        setFound({ of, changes });
      } catch { if (!signal.aborted) setFound((before) => before?.of === of ? before : { of, changes: { why: "connection" } }); }
      if (!signal.aborted && pane.status === "working") timer = setTimeout(() => void look(), 15_000);
    };
    void look(false);
    return () => { stop.abort(); clearTimeout(timer); };
  }, [of, pane?.status, pc?.connection === "live"]);
  return found?.of === of ? found.changes : null;
}
