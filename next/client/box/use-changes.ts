import { useEffect, useState } from "react";
import type { Changes, Failure, Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { fetch } from "../way.ts";

export const refusalOf = async (answer: Response): Promise<Partial<Failure["error"]>> => ((await answer.json().catch(() => null)) as Failure | null)?.error ?? {};
export const whyOf = async (answer: Response): Promise<string> => (await refusalOf(answer)).code ?? "failed";

export async function changesOf(pc: string, pane: string, branch: boolean, signal: AbortSignal): Promise<Changes | { why: string }> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/changes${branch ? "?of=branch" : ""}`, { signal });
  return answer.ok ? await answer.json() as Changes : { why: await whyOf(answer) };
}

/** What changed in the pane's repository, looked at anew when a turn ends and now and then during one. Null until it is known. Panes in one folder have the same, so that what is known stays in sight on the way from one to the other. */
export function useChanges(pc: PcView | undefined, pane: Pane | undefined, branch: boolean): Changes | { why: string } | null {
  const of = `${pc?.address}|${pane?.folder}|${branch}`, [found, setFound] = useState<{ of: string; changes: Changes | { why: string } } | null>(null);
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
  }, [of, pane?.id, pane?.status, pc?.connection === "live"]);
  return found?.of === of ? found.changes : null;
}

/** Tells the pane header how many files changed in the pane's repository, once this part is here. */
export function ChangesCount({ pc, pane, onCount }: { pc: PcView; pane: Pane; onCount: (of: string, count: number) => void }): null {
  const of = `${pc.address}|${pane.folder}`, changes = useChanges(pc, pane, false), count = changes && "files" in changes ? changes.files.length : 0;
  useEffect(() => { onCount(of, count); }, [of, count, onCount]);
  return null;
}
