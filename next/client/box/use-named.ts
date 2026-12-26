import { useEffect, useState } from "react";
import { namedIn } from "./files.ts";

/** Files below `folder` by their paths from there, the likeliest first, or why nobody knows. */
export interface FoundIn { of: string; folder: string; files: readonly string[] | string }

/** What has these `words` in its name below the folder, once somebody has typed them: until then what was found before, or null at first. `plain`: without what begins with a dot. It is read anew with another `again`. */
export function useNamed(pc: string, pane: string, folder: string, words: string, plain: boolean, again?: unknown): FoundIn | null {
  const [found, setFound] = useState<FoundIn | null>(null);
  useEffect(() => {
    if (!words) return;
    const over = new AbortController(), tell = (files: FoundIn["files"]): void => { if (!over.signal.aborted) setFound({ of: words, folder, files }); };
    const wait = setTimeout(() => void namedIn(pc, pane, folder, words, plain, over.signal).then(tell, () => tell("connection")), 150);
    return () => { clearTimeout(wait); over.abort(); };
  }, [pc, pane, folder, words, plain, again]);
  return found;
}
