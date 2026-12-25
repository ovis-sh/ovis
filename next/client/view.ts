import { useEffect, useRef } from "react";
import { Viewing } from "../protocol/v1.ts";
import { fetch } from "./way.ts";

/** The command whose view the page led to by itself, by its request: who was led there is led back. */
export const brought: { by: string | null } = { by: null };

const LOOK_MS = 1_000, PATIENCE_MS = 5_000;
/** Is told once the view that the command `request` opened in the terminal of the pane at `at` is closed there. Asked only while somebody `looks`. */
export function useViewEnds(at: string, request: string | undefined, looks: boolean, over: (request: string) => void): void {
  const told = useRef(over);
  told.current = over;
  useEffect(() => {
    if (!request || !looks) return;
    const left = new AbortController();
    let timer: ReturnType<typeof setTimeout>, closed = 0;
    const look = async (): Promise<void> => {
      const answer = await fetch(`${at}/view`, { signal: AbortSignal.any ? AbortSignal.any([left.signal, AbortSignal.timeout(PATIENCE_MS)]) : left.signal }).then(async (answer) => answer.ok ? Viewing.safeParse(await answer.json()).data?.view : answer.status === 404 ? null : undefined).catch(() => undefined);
      // nobody can tell, or its PC does not know how
      if (left.signal.aborted || answer === null) return;
      // a program that draws itself anew may look like one that is back
      closed = answer === false ? closed + 1 : 0;
      if (closed === 2) told.current(request); else timer = setTimeout(() => void look(), LOOK_MS);
    };
    timer = setTimeout(() => void look(), LOOK_MS);
    return () => { left.abort(); clearTimeout(timer); };
  }, [at, request, looks]);
}
