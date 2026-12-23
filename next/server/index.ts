import { hostname } from "node:os";
import { join } from "node:path";
import { Answer, type Event, type Failure } from "../protocol/v1.ts";
import { List } from "./list.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";

/** Ends a stream, or what is about to be typed, when the right to it ends: takes what ends it, answers how to stop waiting for that. */
export type Until = (end: () => void) => () => void;

export interface Next {
  /** Answers a request that was already let in, or null when its path is none of these. */
  fetch(request: Request, until?: Until): Promise<Response | null>;
}

const failure = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } } satisfies Failure, { status });

const PANE = /^\/v1\/panes\/([^/]+)\/answer$/;

/**
 * The new Ovis on this PC. The old host serves it at its own port and decides who gets in (apps/host/routes/next-routes.ts).
 * `folder` is where it keeps what must outlive it; without one nothing does.
 */
export function createNext(runtime: Runtime, folder: string | null = null, questions = new Questions(runtime), list = new List(runtime, hostname(), 1_000, questions)): Next {
  const talk = new Talk(runtime, questions, new Receipts(folder && join(folder, "next-requests.jsonl")));
  return {
    async fetch(request, until) {
      const { pathname } = new URL(request.url);
      if (!pathname.startsWith("/v1/")) return null;
      const use = (method: string): Response | null => request.method === method ? null : failure(405, "method_not_allowed", `Use ${method}`);
      if (pathname === "/v1/events") return use("GET") ?? events(list, until);
      const [, pane] = PANE.exec(pathname) ?? [];
      if (!pane) return failure(404, "not_found", `There is no ${pathname}`);
      const refused = use("POST");
      if (refused) return refused;
      const access = new AbortController(), done = until?.(() => access.abort());
      try {
        const given = Answer.safeParse(await request.json().catch(() => null));
        if (!given.success) return failure(400, "invalid", "This is no answer");
        const receipt = await talk.answer(decodeURIComponent(pane), given.data, access.signal);
        void list.refresh();
        return Response.json(receipt);
      } finally { done?.(); }
    },
  };
}

/** A line that says nothing: no proxy takes a quiet stream for a dead one, and a phone soon knows that a PC fell silent. */
const PULSE_MS = 3_000;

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
