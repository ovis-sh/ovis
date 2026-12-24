import { useEffect, useRef, useState } from "react";
import type { Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { type Opened, read } from "./read.ts";

const EVERY_MS = 5_000;
/** A longer text is not read again by itself while somebody looks: a log that grows would come whole each time. */
export const MOST_READ = 300_000;

/**
 * What stands at `path`, null until that is known; null as `path` reads nothing. An agent's work is on the disk when its
 * turn ends, so it is read again then, and with each number in `reads`. A plain terminal says of nothing that it is done:
 * so it is read when somebody comes back to the window too, and a folder every few seconds while they see it. The PC
 * answers those with a word where nothing is new. `holds`: somebody writes over it, and is told at the end what is there.
 */
export function useOpened(pc: PcView, pane: Pane, path: string | null, reads: number, { named, holds = false }: { named?: string | undefined; holds?: boolean } = {}): [Opened | null, (opened: Opened) => void] {
  const [opened, setOpened] = useState<Opened | null>(null), now = useRef({ opened, named, holds });
  now.current = { opened, named, holds };
  useEffect(() => {
    if (path === null) return;
    const over = new AbortController(), { signal } = over;
    let timer: ReturnType<typeof setTimeout>, reading = false;
    const look = async (again: boolean): Promise<void> => {
      if (reading || signal.aborted) return;
      reading = true;
      clearTimeout(timer);
      const { opened: before, named } = now.current;
      const found = await read(pc.address, pane.id, path, { signal, named, before: again ? before : null }).catch((): Opened => before ?? { kind: "none", why: "connection" });
      reading = false;
      if (signal.aborted) return;
      // what was saved meanwhile is newer than this answer
      if (now.current.opened === before) setOpened(found);
      later();
    };
    const back = (): void => {
      const { opened, holds } = now.current;
      if (!document.hidden && !holds && !(opened?.kind === "text" && opened.text.length > MOST_READ)) void look(true);
    };
    // an older PC would send all of the folder each time
    const later = (): void => { timer = setTimeout(() => { const { opened } = now.current; if (opened?.kind === "folder" && opened.tag && !document.hidden) void look(true); else later(); }, EVERY_MS); };
    void look(false);
    addEventListener("focus", back, { signal });
    document.addEventListener("visibilitychange", back, { signal });
    return () => { over.abort(); clearTimeout(timer); };
  }, [pc.address, pane.id, pane.folder, path, pane.status, pc.connection === "live", reads]);
  return [opened, setOpened];
}
