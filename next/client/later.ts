import { useSyncExternalStore } from "react";

/** The hook says null until the part is here; `get` fetches it too, and fails where it does not come; `useFailed` says that it did not come when it was last asked for. */
export interface Later<T> { (wanted?: boolean): T | null; get: () => Promise<T>; useFailed: () => boolean }

/**
 * A part of the client that comes after the first picture: nobody waits for a question because of a menu. The hook it
 * gives says null until the part is here, and what uses it does without. Without a connection it is asked for again. It is
 * fetched once somebody wants it, by the hook or with `get`, which fails where it does not come.
 */
export function later<T>(load: () => Promise<T>): Later<T> {
  let part: T | null = null, failed = false, loading: Promise<T> | null = null, asked = false;
  const readers = new Set<() => void>(), tell = (): void => { for (const reader of readers) reader(); };
  const get = (): Promise<T> => loading ??= load().then((loaded) => { part = loaded; failed = false; tell(); return loaded; }, (error: unknown) => { loading = null; failed = true; tell(); throw error; });
  const ask = (): void => { get().catch(() => { setTimeout(ask, 10_000); }); };
  const read = (changed: () => void): (() => void) => { readers.add(changed); return () => readers.delete(changed); };
  const want = (changed: () => void): (() => void) => {
    if (!asked) { asked = true; ask(); }
    return read(changed);
  };
  return Object.assign((wanted = true) => useSyncExternalStore(wanted ? want : read, () => part), { get, useFailed: () => useSyncExternalStore(read, () => failed) });
}
