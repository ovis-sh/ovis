import { useSyncExternalStore } from "react";

/**
 * The PCs one of your PCs reaches over a live link right now, as the map's live reads of each On PC's pc-links found
 * (usePcLinks): positive evidence that PC is up, which every row of it reads (PagePcs), never the reverse. A cached or
 * dimmed answer adds nothing, and nothing is kept once the map that read it is gone.
 */
const readers = new Map<object, readonly string[]>();
const hearers = new Set<() => void>();
let reached: ReadonlySet<string> = new Set();

export function reportReached(reader: object, ids: readonly string[] | null): void {
  if (ids === null || ids.length === 0) readers.delete(reader);
  else readers.set(reader, ids);
  const next = new Set([...readers.values()].flat());
  if (next.size === reached.size && [...next].every(id => reached.has(id))) return;
  reached = next;
  for (const heard of [...hearers]) heard();
}

const subscribe = (heard: () => void) => {
  hearers.add(heard);
  return () => { hearers.delete(heard); };
};

export function useReachedPcs(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => reached);
}
