import { hostname } from "node:os";
import type { Event, Failure } from "../protocol/v1.ts";
import { List } from "./list.ts";
import type { Runtime } from "./runtime.ts";

/** Ends a stream when the right to read it ends: takes the stream's own end, answers how to stop waiting for it. */
export type Until = (end: () => void) => () => void;

export interface Next {
  /** Answers a request that was already let in, or null when its path is none of these. */
  fetch(request: Request, until?: Until): Promise<Response | null>;
}

const failure = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } } satisfies Failure, { status });

/** The new Ovis on this PC. The old host serves it at its own port and decides who gets in (apps/host/routes/next-routes.ts). */
export function createNext(runtime: Runtime, list = new List(runtime, hostname())): Next {
  return {
    async fetch(request, until) {
      const { pathname } = new URL(request.url);
      if (!pathname.startsWith("/v1/")) return null;
      if (pathname !== "/v1/events") return failure(404, "not_found", `There is no ${pathname}`);
      if (request.method !== "GET") return failure(405, "method_not_allowed", "Use GET");
      return events(list, until);
    },
  };
}

/** A line that says nothing, so that no proxy takes a quiet stream for a dead one. */
const PULSE_MS = 15_000;

/**
 * The list, as it changes. Nothing is kept for a reader: what is told is written when it reads, and who was slower than
 * the changes is told everything afresh. So a reader that stops reading costs nothing, however long the list is.
 */
function events(list: List, until: Until | undefined): Response {
  const encoder = new TextEncoder();
  const ends: (() => void)[] = [];
  let open = true;
  let due: (() => string) | undefined;
  let wake = (): void => {};
  const end = (): void => {
    open = false;
    due = undefined;
    wake();
    for (const stop of ends.splice(0)) stop();
  };
  /** Undone at the end, or at once where the end came first. */
  const atEnd = (stop: () => void): void => { if (open) ends.push(stop); else stop(); };
  const tell = (text: () => string): void => {
    if (!open) return;
    due = text;
    wake();
  };
  const body = new ReadableStream<Uint8Array>({
    async start(stream) {
      const pulse = setInterval(() => { if (!due) tell(() => ":\n\n"); }, PULSE_MS);
      atEnd(() => clearInterval(pulse));
      if (until) atEnd(until(() => { if (open) stream.close(); end(); }));
      atEnd(await list.listen((event) => tell(due ? () => line(list.all()) : () => line(event))));
    },
    async pull(stream) {
      while (open && !due) await new Promise<void>((resolve) => { wake = resolve; });
      if (open && due) stream.enqueue(encoder.encode(due()));
      due = undefined;
    },
    cancel: end,
  }, { highWaterMark: 0 });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

const line = (event: Event): string => `data: ${JSON.stringify(event)}\n\n`;
