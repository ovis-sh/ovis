import { useEffect, useSyncExternalStore } from "react";
import { heldUntil } from "./bring.ts";
import { newerPage } from "./page.ts";
import { restOfStyle } from "./rest-style.ts";

const withStyle = <T,>(load: () => Promise<T>): Promise<T> => { const style = restOfStyle(); return Promise.all([heldUntil(style, load), style]).then(([part]) => part); };

/** The hook says null until the part is here; `get` fetches it too, and fails where it does not come; `want` fetches it until it does; `useFailed` says that it did not come when it was last asked for. */
export interface Later<T> { (wanted?: boolean): T | null; get: () => Promise<T>; want: () => void; useFailed: () => boolean }

let before: Promise<void> | undefined, over: (() => void) | undefined;
/** The page was opened at something that lies over a screen: until that stands, or for so long at most, what is drawn under it asks for no part but those that `isFirst`: what it is made of, and what somebody has to be told at once. There is one processor for all, and Safari's may be busy for seconds. */
export function firstThat(most = 8_000): Promise<void> {
  return before = new Promise<void>((done) => { over = done; setTimeout(done, most); }).then(() => { before = undefined; });
}
/** It stands, once `here`: the others may come. */
export const useStands = (here: boolean): void => useEffect(() => { if (here) over?.(); }, [here]);

/**
 * A part of the client that comes after the first picture: nobody waits for a question because of a menu. The hook it
 * gives says null until the part is here, and what uses it does without. Without a connection it is asked for again, but not
 * once its PC was updated, which has it no more. Its style is asked for beside it, and it is run once that is here: a part may draw by itself as it is run, and none is made twice because of its style. It is fetched once somebody wants it, by the hook or with `get`, which fails where it does not come.
 */
export function later<T>(load: () => Promise<T>, isFirst = false): Later<T> {
  let part: T | null = null, failed = false, loading: Promise<T> | null = null, asked = false;
  const readers = new Set<() => void>(), tell = (): void => { for (const reader of readers) reader(); };
  const bring = (): Promise<T> => loading ??= withStyle(load).then((loaded) => { part = loaded; failed = false; tell(); return loaded; }, (error: unknown) => { loading = null; failed = true; if (isFirst) over?.(); tell(); throw error; });
  // somebody wants it now: that it failed before is said no longer, but while it is asked for again by itself it is
  const get = (): Promise<T> => { if (failed) { failed = false; tell(); } return bring(); };
  const waits = async (): Promise<void> => { if (await newerPage() === undefined) setTimeout(() => { bring().catch(waits); }, 10_000); };
  const read = (changed: () => void): (() => void) => { readers.add(changed); return () => readers.delete(changed); };
  const asks = (): void => { get().catch(waits); };
  const want = (): void => { if (!asked) { asked = true; if (before && !isFirst) void before.then(asks); else asks(); } };
  const wanting = (changed: () => void): (() => void) => { want(); return read(changed); };
  return Object.assign((wanted = true) => useSyncExternalStore(wanted ? wanting : read, () => part), { get, want, useFailed: () => useSyncExternalStore(read, () => failed) });
}
