import { useSyncExternalStore } from "react";
import * as z from "zod/mini";
import { within } from "./outbox.ts";
import { ended, fetch, joins, type Joining, SERVED } from "./way.ts";

/** A device that was removed on this PC and asks to come back over Tailscale, which has proven what it is and whose. */
export interface Returning { readonly id: string; readonly hostname: string; readonly login: string | null; readonly asked_at: string }
export interface Asks { readonly joining: readonly Joining[]; readonly returning: Returning | null; readonly over: Awaited<ReturnType<NonNullable<typeof ended>>> }

/** This PC's own window, which alone may let such a device in (apps/host/services/access/tailnet-nodes.ts). */
const HERE = SERVED && /^(?:localhost$|127\.|\[::1\]$)/.test(location.hostname), NODES = "/api/devices/tailnet-nodes";
const Nodes = z.object({ pending: z.nullable(z.object({ id: z.string(), hostname: z.string(), login: z.nullable(z.string()), asked_at: z.string() })) });

/** The account's service is asked no sooner than this page has shown what somebody came to see, then so often, and by who comes back not at once again. */
const FIRST_MS = 2_000, ACCOUNT_MS = 120_000, AGAIN_MS = 5_000;
/** A device gives up after two minutes. */
const DEVICE_MS = 15_000;

let now: Asks = { joining: [], returning: null, over: null };
const readers = new Set<() => void>();
const tell = (news: Partial<Asks>): void => { now = { ...now, ...news }; for (const reader of readers) reader(); };
const warn = (error: unknown): void => { console.warn("Ovis: who asks to be let in was not looked for", error instanceof Error ? error.name : ""); };

/** Asks `find` now and `every` so often while the page is seen; whoever comes back to it hears at once, and `again` asks anew. What it found last stays where it fails. */
function follow(find: () => Promise<void>, first: number, every: number): { again: () => void; end: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined, last = -Infinity, asks = false, anew = false, over = false;
  const look = async (): Promise<void> => {
    clearTimeout(timer);
    if (over || document.hidden) return;
    // what is asked meanwhile may be answered from before: it is asked once more
    if (asks) { anew = true; return; }
    [asks, anew, last] = [true, false, performance.now()];
    await find().catch(warn);
    asks = false;
    next(anew ? 0 : every);
  };
  const next = (ms: number): void => { clearTimeout(timer); if (!over) timer = setTimeout(() => void look(), ms); };
  // an alert that was tapped brings the app to the front, or only its window
  const back = (): void => { if (!document.hidden && last > -Infinity) next(Math.max(0, last + AGAIN_MS - performance.now())); };
  next(first);
  document.addEventListener("visibilitychange", back);
  addEventListener("focus", back);
  return { again: () => void look(), end: () => { over = true; clearTimeout(timer); document.removeEventListener("visibilitychange", back); removeEventListener("focus", back); } };
}

let running: readonly ReturnType<typeof follow>[] = [];
function subscribe(reader: () => void): () => void {
  readers.add(reader);
  if (readers.size === 1) running = [
    ...joins || ended ? [follow(async () => {
      try { if (joins) tell({ joining: await joins() }); } finally {
        // a sign-in may turn out to be over only as they are asked for
        if (ended) { const over = await ended(); tell(over ? { over, joining: [] } : { over }); }
      }
    }, FIRST_MS, ACCOUNT_MS)] : [],
    ...HERE ? [follow(async () => {
      const answer = await fetch(NODES, { cache: "no-store", signal: within(10_000) });
      tell({ returning: answer.ok ? Nodes.parse(await answer.json()).pending : null });
    }, 0, DEVICE_MS)] : [],
  ];
  return () => { readers.delete(reader); if (readers.size === 0) { for (const each of running) each.end(); running = []; } };
}
export const useAsks = (): Asks => useSyncExternalStore(subscribe, () => now);
/** As after an answer: what waits now, and not only when its time has come. */
export const lookAgain = (): void => { for (const each of running) each.again(); };

/** `changed`: it waits no more, and nothing was done. */
export async function answerDevice({ id }: Returning, allow: boolean): Promise<"done" | "changed" | "locked" | "failed"> {
  try {
    const { ok, status } = await fetch(`${NODES}/answer`, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ id, decision: allow ? "allow" : "decline" }), signal: within(20_000) });
    return ok ? "done" : status === 404 ? "changed" : status === 423 ? "locked" : "failed";
  } catch { return "failed"; }
}
