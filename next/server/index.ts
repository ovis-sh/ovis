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

/** The list, as it changes. One event waits for the reader at a time: whoever is slower than the changes gets everything afresh after it. */
function events(list: List, until: Until | undefined): Response {
  const encoder = new TextEncoder();
  const ends: (() => void)[] = [];
  const end = (): void => { for (const stop of ends.splice(0)) stop(); };
  let behind = false;
  const body = new ReadableStream<Uint8Array>({
    async start(stream) {
      let open = true;
      const free = (): boolean => (stream.desiredSize ?? 0) > 0;
      ends.push(() => { open = false; });
      if (until) ends.push(until(() => { if (open) stream.close(); end(); }));
      const pulse = setInterval(() => { if (free()) stream.enqueue(encoder.encode(":\n\n")); }, PULSE_MS);
      ends.push(() => clearInterval(pulse));
      const stop = await list.listen((event) => {
        behind ||= !free();
        if (!behind) stream.enqueue(encoder.encode(line(event)));
      });
      if (open) ends.push(stop); else stop();
    },
    pull(stream) {
      if (behind) stream.enqueue(encoder.encode(line(list.all())));
      behind = false;
    },
    cancel: end,
  }, { highWaterMark: 1 });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

const line = (event: Event): string => `data: ${JSON.stringify(event)}\n\n`;
