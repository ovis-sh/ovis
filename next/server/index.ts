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
export function createNext(runtime: Runtime): Next {
  const list = new List(runtime, hostname());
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

/** How many bytes a reader may fall behind. It is cut off then, connects again and is told everything afresh. */
const BEHIND = 1_000_000;
/** A line that says nothing, so that no proxy takes a quiet stream for a dead one. */
const PULSE_MS = 15_000;

function events(list: List, until: Until | undefined): Response {
  const encoder = new TextEncoder();
  const ends: (() => void)[] = [];
  const end = (): void => { for (const stop of ends.splice(0)) stop(); };
  const body = new ReadableStream<Uint8Array>({
    async start(stream) {
      let open = true;
      const close = (): void => { if (open) stream.close(); end(); };
      const write = (text: string): void => {
        if (!open) return;
        if ((stream.desiredSize ?? 0) <= 0) return close();
        stream.enqueue(encoder.encode(text));
      };
      ends.push(() => { open = false; });
      if (until) ends.push(until(close));
      const pulse = setInterval(() => write(":\n\n"), PULSE_MS);
      ends.push(() => clearInterval(pulse));
      const stop = await list.listen((event: Event) => write(`data: ${JSON.stringify(event)}\n\n`));
      if (open) ends.push(stop); else stop();
    },
    cancel: end,
  }, new ByteLengthQueuingStrategy({ highWaterMark: BEHIND }));
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
