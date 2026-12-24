import { useEffect, useState } from "react";
import type { Changes, Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { changesOf } from "./files.ts";

/** What changed in the pane's repository, looked at anew when a turn ends and now and then during one. Null until it is known. */
export function useChanges(pc: PcView | undefined, pane: Pane | undefined, branch: boolean): Changes | { why: string } | null {
  const of = `${pc?.address}|${pane?.id}|${pane?.folder}|${branch}`, [found, setFound] = useState<{ of: string; changes: Changes | { why: string } } | null>(null);
  useEffect(() => {
    if (!pc || !pane) return;
    let closed = false, asked: AbortController, timer: ReturnType<typeof setTimeout>;
    // the next one waits for this one, as a large repository may take longer than the time between them
    const look = async (): Promise<void> => {
      asked = new AbortController();
      timer = setTimeout(() => asked.abort(), 90_000);
      const changes = await changesOf(pc.address, pane.id, branch, asked.signal).catch(() => null);
      if (closed) return;
      setFound((before) => changes ? { of, changes } : before?.of === of ? before : { of, changes: { why: "connection" } });
      later();
    };
    const later = (): void => { clearTimeout(timer); if (pane.status === "working") timer = setTimeout(() => { if (document.hidden) later(); else void look(); }, 15_000); };
    void look();
    return () => { closed = true; asked.abort(); clearTimeout(timer); };
  }, [of, pane?.status, pc?.connection === "live"]);
  return found?.of === of ? found.changes : null;
}
