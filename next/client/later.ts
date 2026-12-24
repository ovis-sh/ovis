import { useSyncExternalStore } from "react";

/**
 * A part of the client that comes after the first picture: nobody waits for a question because of a menu. The hook it
 * gives says null until the part is here, and what uses it does without. Without a connection it is asked for again. It is
 * fetched once somebody wants it.
 */
export function later<T>(load: () => Promise<T>): (wanted?: boolean) => T | null {
  let part: T | null = null, asked = false;
  const readers = new Set<() => void>();
  const ask = (): void => { load().then((loaded) => { part = loaded; for (const reader of readers) reader(); }, () => { setTimeout(ask, 10_000); }); };
  const subscribe = (changed: () => void): (() => void) => {
    readers.add(changed);
    if (!asked) { asked = true; ask(); }
    return () => readers.delete(changed);
  };
  const none = () => () => {};
  return (wanted = true) => useSyncExternalStore(wanted ? subscribe : none, () => part);
}
