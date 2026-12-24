import { useEffect, useState } from "react";
import type { Changes, Pane } from "../../protocol/v1.ts";
import { useNow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { changesOf } from "./files.ts";

/** What changed in the pane's repository, looked at anew when a turn ends and now and then during one. Null until it is known. */
export function useChanges(pc: PcView | undefined, pane: Pane | undefined, branch: boolean): Changes | { why: string } | null {
  const of = `${pc?.address}|${pane?.id}|${pane?.folder}|${branch}`, [found, setFound] = useState<{ of: string; changes: Changes | { why: string } } | null>(null);
  const now = useNow(15_000), tick = pane?.status === "working" ? now : 0;
  useEffect(() => {
    if (!pc || !pane || (tick && document.hidden)) return;
    const stop = new AbortController();
    changesOf(pc.address, pane.id, branch, stop.signal).then((changes) => setFound({ of, changes }), () => { if (!stop.signal.aborted) setFound((before) => before?.of === of ? before : { of, changes: { why: "connection" } }); });
    return () => stop.abort();
  }, [of, pane?.status, pc?.connection === "live", tick]);
  return found?.of === of ? found.changes : null;
}
