import { useSyncExternalStore } from "react";

/**
 * A part of the client that comes after the first picture: nobody waits for a question because of a menu. The hook it
 * gives says null until the part is here, and what uses it does without. Without a connection it is asked for again. It is
 * fetched once somebody wants it, by the hook or with `get`, which fails where it does not come.
 */
export function later<T>(load: () => Promise<T>): ((wanted?: boolean) => T | null) & { get: () => Promise<T> } {
  let part: T | null = null, loading: Promise<T> | null = null, asked = false;
  const readers = new Set<() => void>();
  const get = (): Promise<T> => loading ??= load().then((loaded) => { part = loaded; for (const reader of readers) reader(); return loaded; }, (error: unknown) => { loading = null; throw error; });
  const ask = (): void => { get().catch(() => { setTimeout(ask, 10_000); }); };
  const read = (changed: () => void): (() => void) => { readers.add(changed); return () => readers.delete(changed); };
  const want = (changed: () => void): (() => void) => {
    if (!asked) { asked = true; ask(); }
    return read(changed);
  };
  return Object.assign((wanted = true) => useSyncExternalStore(wanted ? want : read, () => part), { get });
}
