import { hostname } from "node:os";
import { join } from "node:path";
import { AlertDevice, type AlertKey, Answer, type Chat, type Commands, type Detail, type Event, type Failure, Message, type Receipt, Seen, Stop, type Uploaded } from "../protocol/v1.ts";
import { agentOf } from "../agents/index.ts";
import { Alerts } from "./alerts.ts";
import { Chats } from "./chats.ts";
import { List } from "./list.ts";
import { type Access, Push } from "./push.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { keep } from "./upload.ts";

/** Ends a stream, or what is about to be typed, when the right to it ends: takes what ends it, answers how to stop waiting for that. */
export type Until = (end: () => void) => () => void;

export interface Next {
  /** Answers a request that was already let in, or null when its path is none of these. `owner`: who asks, as the host knows them; null for the person at this PC. */
  fetch(request: Request, until?: Until, owner?: string | null): Promise<Response | null>;
}

/** What the host knows of the people and the devices, for the alerts that go to them. */
export interface Host {
  /** What this owner may do now. */
  access(owner: string | null): Access;
  /** Nobody wants to hear of this pane. */
  muted(pane: string): boolean;
}

const failure = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } } satisfies Failure, { status });

/** So long after a device said that somebody uses Ovis there, nothing calls. It says so again every 30 seconds. */
const HERE_MS = 45_000;

const PANE = /^\/v1\/panes\/([^/]+)\/(?:(answer|message|stop|files|seen|commands)|chat(?:\/([^/]+))?)$/;

/**
 * The new Ovis on this PC. The old host serves it at its own port and decides who gets in (apps/host/routes/next-routes.ts).
 * `folder` is where it keeps what must outlive it; without one nothing does. Alerts need it and the `host`.
 */
export function createNext(runtime: Runtime, folder: string | null = null, host: Host | null = null, chats = new Chats(runtime), questions = new Questions(runtime, chats), list = new List(runtime, hostname(), 1_000, chats, questions, new Rests(runtime, chats, folder && join(folder, "next-seen.json")), host ? (pane) => host.muted(pane) : undefined)): Next {
  const talk = new Talk(runtime, questions, chats, new Receipts(folder && join(folder, "next-requests.jsonl")));
  /** What types: each checks its body, and answers with a receipt. */
  const acts: Record<string, (pane: string, body: unknown, access: AbortSignal) => Promise<Receipt> | null> = {
    answer: (pane, body, access) => { const given = Answer.safeParse(body); return given.success ? talk.answer(pane, given.data, access) : null; },
    message: (pane, body, access) => { const given = Message.safeParse(body); return given.success ? talk.message(pane, given.data, access) : null; },
    stop: (pane, body, access) => { const given = Stop.safeParse(body); return given.success ? talk.stop(pane, given.data, access) : null; },
  };

  async function chat(pane: string, entry: string | undefined, asked: URLSearchParams): Promise<Response> {
    const [conversation, before, after] = ["conversation", "before", "after"].map((name) => asked.get(name) ?? undefined);
    try {
      if (!entry) return Response.json(await chats.read(pane, { conversation, before, after }) satisfies Chat);
      const text = await chats.detail(pane, conversation ?? "", entry);
      if (text !== null) return Response.json({ text } satisfies Detail);
    } catch { /* no such pane, or a place that is none */ }
    return failure(404, "not_found", entry ? "This entry is not in the pane's conversation" : `There is no chat of ${pane}`);
  }

  async function commands(pane: string): Promise<Response> {
    const known = await Promise.all([runtime.state(pane), runtime.running(pane)]).then(([state, { folder }]) => state && agentOf(state.agent)?.commands?.(folder)).catch(() => null);
    return known ? Response.json({ commands: known } satisfies Commands) : failure(404, "not_found", `Nobody knows the commands of ${pane}`);
  }

  let here = -Infinity;
  const push = folder !== null && host ? new Push(folder, (owner) => host.access(owner)) : null;
  const alerts = push && new Alerts(push, join(folder!, "next-called.json"), list, () => Date.now() - here < HERE_MS);
  void alerts?.follow();

  async function alert(request: Request, endpoint: string | null, owner: string | null): Promise<Response> {
    if (!push || !alerts) return failure(404, "not_found", "This PC sends no alerts");
    if (request.method === "GET") return Response.json({ key: push.key() } satisfies AlertKey);
    if (request.method === "DELETE") push.unsubscribe(endpoint ?? "", owner);
    else if (request.method === "PUT") {
      const given = AlertDevice.safeParse(await request.json().catch(() => null));
      const result = given.success ? push.subscribe(given.data, owner) : "invalid";
      if (result !== "taken") return result === "gone" ? failure(410, "gone", "The push service has given this address up") : failure(400, "invalid", "This is no device for alerts");
    } else return failure(405, "method_not_allowed", "Use GET, PUT or DELETE");
    void alerts.follow();
    return new Response(null, { status: 204 });
  }

  return {
    async fetch(request, until, owner = null) {
      const { pathname, searchParams } = new URL(request.url);
      if (!pathname.startsWith("/v1/")) return null;
      const use = (method: string): Response | null => request.method === method ? null : failure(405, "method_not_allowed", `Use ${method}`);
      if (pathname === "/v1/events") return use("GET") ?? events(list, until);
      if (pathname === "/v1/alerts") return alert(request, searchParams.get("endpoint"), owner);
      if (pathname === "/v1/here") {
        const refused = use("POST");
        if (!refused) here = Date.now();
        return refused ?? new Response(null, { status: 204 });
      }
      const [found, id, what, entry] = PANE.exec(pathname) ?? [];
      if (!found) return failure(404, "not_found", `There is no ${pathname}`);
      const pane = decodeURIComponent(id!);
      if (!what) return use("GET") ?? chat(pane, entry, searchParams);
      if (what === "commands") return use("GET") ?? commands(pane);
      const refused = use("POST");
      if (refused) return refused;
      if (what === "files") {
        const path = await runtime.running(pane).then(({ folder }) => keep(folder, searchParams.get("name") ?? "", request.body)).catch(() => undefined);
        return path ? Response.json({ path } satisfies Uploaded)
          : path === null ? failure(413, "too_large", "A file may have 32 MB") : failure(500, "failed", "The file could not be kept");
      }
      if (what === "seen") {
        const given = Seen.safeParse(await request.json().catch(() => null));
        if (!given.success) return failure(400, "invalid", "This is no seen");
        try { await list.seen(pane, given.data.since); } catch { return failure(500, "failed", "Nobody could be told that it was seen"); }
        return new Response(null, { status: 204 });
      }
      const access = new AbortController(), done = until?.(() => access.abort());
      try {
        const receipt = await acts[what]!(pane, await request.json().catch(() => null), access.signal);
        if (!receipt) return failure(400, "invalid", `This is no ${what}`);
        if (what === "message" && receipt.result !== "refused") list.expect(pane);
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
