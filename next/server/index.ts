import { homedir, hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { AlertDevice, type AlertKey, Answer, AsideQuestion, Change, type Changed, type Changes, type Chat, type Commands, type Detail, type Event, type Failure, type Finds, type Load, Message, ModelChange, type Models, type NamedFiles, type Receipt, Seen, Stop, type Uploaded } from "../protocol/v1.ts";
import { changes, patch } from "./changes.ts";
import { agentOf } from "../agents/index.ts";
import { Alerts } from "./alerts.ts";
import { Asides } from "./aside.ts";
import { Chats } from "./chats.ts";
import { Files, MOST_EDITED, Refused, revoked } from "./files.ts";
import { Limits } from "./limits.ts";
import { List } from "./list.ts";
import { Named } from "./named.ts";
import { load } from "./load.ts";
import { type Access, Push } from "./push.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Terminals, type Wired } from "./terminals.ts";
import { Turns } from "./turns.ts";
import { keep } from "./upload.ts";

/** Ends a stream, or what is about to be typed, when the right to it ends: takes what ends it, answers how to stop waiting for that. */
export type Until = (end: () => void) => () => void;

export interface Next {
  /** Answers a request that was already let in, or null when its path is none of these. `owner`: who asks, as the host knows them; null for the person at this PC. `types`: it may type, not only look, which it is told; what it asks for is let in or refused before. */
  fetch(request: Request, until?: Until, owner?: string | null, types?: boolean): Promise<Response | null>;
  /** Who is to be handed the WebSocket that asks for `url`, or null when there is none there. */
  socket(url: URL, types: boolean): Wired | null;
  /** Ends what it started beside the terminals; over once nothing of it is left. */
  stop(): Promise<void>;
}

/** What the host knows that next/ does not. Without it no allowance is read and nobody is alerted. */
export interface Host {
  /** Whether the accounts' allowance is to be read and shown; null while nobody said so for all devices: each says it for itself then. */
  usage(): boolean | null;
  /** The ids of accounts whose allowance is not to be read, null for all. */
  hidden(): ReadonlySet<string> | null;
  /** The same ids in the order somebody put them in. */
  order(): readonly string[];
  /** Folders with the host's records, beside its own one: nobody reaches into them. */
  kept: readonly string[];
  /** What the owner of a device may do now. */
  access(owner: string | null): Access;
  /** Nobody wants to hear of this pane. */
  muted(pane: string): boolean;
  /** The other PCs it passes requests on to, in the order they are listed. */
  others(): { id: string; name: string }[];
}

const failure = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } } satisfies Failure, { status });

/** So long after a device said that somebody uses Ovis there, nothing calls. It says so again every 30 seconds. */
const HERE_MS = 45_000;

/** Why a file was not given, not written or not compared. */
function refusal(error: unknown): Response {
  if (error instanceof Refused) {
    const answer = failure(error.status, error.code, error.message);
    if (error.tag) answer.headers.set("etag", error.tag);
    return answer;
  }
  const { code } = error as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR") return failure(404, "not_found", "There is no such file");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return failure(403, "not_allowed", "This PC does not allow it");
  return failure(500, "failed", "This could not be read or written");
}

/** Another page, also one of another port of this PC, must not even draw what it cannot read. */
const isForeign = (request: Request): boolean => !["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"));

const PANE = /^\/v1\/panes\/([^/]+)\/(?:(answer|message|stop|files|seen|terminal|commands|changes|model|aside)|chat(?:\/([^/]+)(?:\/(\d+))?)?)$/;

/**
 * The new Ovis on this PC. The old host serves it at its own port and decides who gets in (apps/host/routes/next-routes.ts).
 * `folder` is where it keeps what must outlive it; without one nothing does. Alerts need it and the `host`.
 */
export function createNext(runtime: Runtime, folder: string | null = null, host: Host | null = null, chats = new Chats(runtime), questions = new Questions(runtime, chats), list = new List(runtime, hostname(), 1_000, chats, questions, new Rests(runtime, chats, folder && join(folder, "next-seen.json")), folder && host ? new Limits(folder, () => host.usage() ?? list.wantsLimits ? host.hidden() : null, () => host.order()) : null, host ? (pane) => host.muted(pane) : undefined, host ? () => host.others() : undefined)): Next {
  const files = new Files([...folder ? [folder] : [], ...host?.kept ?? []]);
  const asides = new Asides(chats), named = new Named(files.closed);
  const turns = new Turns(), terminals = new Terminals(runtime, turns);
  const talk = new Talk(runtime, questions, chats, new Receipts(folder && join(folder, "next-requests.jsonl")), turns);
  /** What types: each checks its body, and answers with a receipt. */
  const acts: Record<string, (pane: string, body: unknown, access: AbortSignal) => Promise<Receipt> | null> = {
    answer: (pane, body, access) => { const given = Answer.safeParse(body); return given.success ? talk.answer(pane, given.data, access) : null; },
    message: (pane, body, access) => { const given = Message.safeParse(body); return given.success ? talk.message(pane, given.data, access) : null; },
    model: (pane, body, access) => { const given = ModelChange.safeParse(body); return given.success ? talk.model(pane, given.data, access) : null; },
    stop: (pane, body, access) => { const given = Stop.safeParse(body); return given.success ? talk.stop(pane, given.data, access) : null; },
  };

  /** A picture out of a record, which stays what it is: the browser asks for it once. */
  async function picture(request: Request, pane: string, entry: string, n: number, conversation: string): Promise<Response> {
    if (isForeign(request)) return failure(403, "cross_site", "Only Ovis itself reads pictures here");
    const found = await chats.picture(pane, conversation, entry, n).catch(() => null);
    return !found ? failure(404, "not_found", "This entry has no such picture") : new Response(Buffer.from(found.data, "base64"), {
      headers: { "content-type": found.type, "cache-control": "private, max-age=86400, immutable", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-security-policy": "sandbox; default-src 'none'" },
    });
  }

  async function chat(pane: string, entry: string | undefined, asked: URLSearchParams): Promise<Response> {
    const [conversation, before, after] = ["conversation", "before", "after"].map((name) => asked.get(name) ?? undefined);
    try {
      if (!entry) return Response.json(await chats.read(pane, { conversation, before, after }) satisfies Chat);
      const detail = await chats.detail(pane, conversation ?? "", entry);
      if (detail) return Response.json(detail satisfies Detail);
    } catch { /* no such pane, or a place that is none */ }
    return failure(404, "not_found", entry ? "This entry is not in the pane's conversation" : `There is no chat of ${pane}`);
  }

  /** A file or a folder of this PC. */
  async function file(request: Request, asked: URLSearchParams, until: Until | undefined): Promise<Response> {
    if (isForeign(request)) return failure(403, "cross_site", "Only Ovis itself reads files here");
    const path = asked.get("path") ?? "", pane = asked.get("pane"), access = new AbortController(), done = until?.(() => access.abort());
    try {
      const folder = pane === null ? "" : (await runtime.running(pane)).folder;
      if (request.method === "GET") {
        const answer = await files.read(path, folder, { range: request.headers.get("range"), download: asked.has("download"), until });
        if (!access.signal.aborted) return answer;
        await answer.body?.cancel();
        throw revoked();
      }
      const tag = request.headers.get("if-match");
      if (!tag) return failure(428, "no_tag", "Say with If-Match which text this one follows");
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of request.body ?? []) {
        size += part.length;
        if (size > MOST_EDITED) return failure(413, "too_large", "This text is too long to edit here");
        parts.push(part);
      }
      return new Response(null, { status: 204, headers: { etag: await files.write(path, folder, tag, Buffer.concat(parts), access.signal) } });
    } catch (error) { return refusal(error); } finally { done?.(); }
  }

  /** What changed in the pane's repository, or in one file of it. */
  async function changed(pane: string, asked: URLSearchParams): Promise<Response> {
    try {
      const { folder } = await runtime.running(pane), path = asked.get("path");
      if (path === null) return Response.json(await changes(folder, asked.get("of") === "branch", files) satisfies Changes, { headers: { "cache-control": "no-store" } });
      return new Response(await patch(folder, asked.get("from") ?? "", path, asked.get("was"), files), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    } catch (error) { return refusal(error); }
  }

  async function search(pane: string, asked: URLSearchParams): Promise<Response> {
    const words = asked.get("words") ?? "";
    if (!words.trim() || words.length > 200) return failure(400, "invalid", "Say with `words` what to look for, in 200 letters at most");
    const finds = await chats.search(pane, words, asked.get("conversation") ?? undefined, asked.get("before") ?? undefined).catch(() => undefined);
    return finds ? Response.json(finds satisfies Finds) : finds === null ? failure(409, "gone", "The pane is in another conversation, or in none that is written down") : failure(404, "not_found", `There is no chat of ${pane}`);
  }

  let changing: Promise<unknown> = Promise.resolve();
  /** A change of the tabs, one after the other: each finds what the last one left. */
  async function change(request: Request, until: Until | undefined): Promise<Response> {
    const access = new AbortController(), over = until?.(() => access.abort());
    try {
      const wanted = Change.safeParse(await request.json().catch(() => null));
      if (!wanted.success) return failure(400, "invalid", "This is no change of a layout");
      const done = changing.then(() => { if (access.signal.aborted) throw revoked(); return runtime.change(wanted.data, access.signal); });
      changing = done.catch(() => {});
      return Response.json({ pane: await done } satisfies Changed);
    } catch (error) {
      return error instanceof Refused ? refusal(error) : failure(409, "not_done", error instanceof Error ? error.message : String(error));
    } finally {
      over?.();
      void list.refresh();
    }
  }

  async function commands(pane: string): Promise<Response> {
    const known = await Promise.all([runtime.state(pane), runtime.running(pane)]).then(([state, { folder }]) => state && agentOf(state.agent)?.commands?.(isAbsolute(folder) ? folder : homedir())).catch(() => null);
    return known ? Response.json({ commands: known } satisfies Commands) : failure(404, "not_found", `Nobody knows the commands of ${pane}`);
  }

  async function models(pane: string, program: string | null): Promise<Response> {
    const known = await runtime.state(pane).then((state) => state && agentOf(state.agent)?.models).catch(() => null), listed = await known?.list();
    // another one that came meanwhile has others
    if (await chats.program(pane).catch(() => undefined) !== program) return failure(409, "gone", "Another program runs there now");
    return known && listed?.length ? Response.json({ models: listed, ...known.keeps && { keeps: true } } satisfies Models)
      : failure(known ? 502 : 404, known ? "not_told" : "not_found", known ? "The program did not say which models it has" : `The model of ${pane} is chosen in its terminal`);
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
    stop: () => asides.stop(),
    socket({ pathname, searchParams }, types) {
      const [, pane, what] = PANE.exec(pathname) ?? [];
      return what === "terminal" ? terminals.connect(decodeURIComponent(pane!), searchParams, types) : null;
    },
    async fetch(request, until, owner = null, types = true) {
      const { pathname, searchParams } = new URL(request.url);
      if (!pathname.startsWith("/v1/")) return null;
      const use = (method: string): Response | null => request.method === method ? null : failure(405, "method_not_allowed", `Use ${method}`);
      if (pathname === "/v1/events") {
        const wanted = searchParams.has("usage");
        return use("GET") ?? events(list, until, types, { wanted, shown: () => host?.usage() ?? wanted });
      }
      if (pathname === "/v1/layout") return use("POST") ?? change(request, until);
      if (pathname === "/v1/limits") return use("GET") ?? list.readLimits().then(() => new Response(null, { status: 204 }));
      if (pathname === "/v1/load") return use("GET") ?? Response.json(await load() satisfies Load, { headers: { "cache-control": "no-store" } });
      if (pathname === "/v1/files") return (request.method === "PUT" ? null : use("GET")) ?? file(request, searchParams, until);
      if (pathname === "/v1/alerts") return alert(request, searchParams.get("endpoint"), owner);
      if (pathname === "/v1/here") {
        const refused = use("POST");
        if (!refused) here = Date.now();
        return refused ?? new Response(null, { status: 204 });
      }
      const [found, id, what, entry, n] = PANE.exec(pathname) ?? [];
      if (!found) return failure(404, "not_found", `There is no ${pathname}`);
      if (what === "terminal") return failure(426, "upgrade_required", "This is a WebSocket, whose address says who looks and with what room");
      const pane = decodeURIComponent(id!);
      if (what === "changes") return use("GET") ?? changed(pane, searchParams);
      if (n !== undefined) return use("GET") ?? picture(request, pane, entry!, Number(n), searchParams.get("conversation") ?? "");
      if (entry === "search") return use("GET") ?? search(pane, searchParams);
      if (!what) return use("GET") ?? chat(pane, entry, searchParams);
      if (what === "commands") return use("GET") ?? commands(pane);
      if (what === "model" && request.method === "GET") return models(pane, searchParams.get("program"));
      if (what === "files" && request.method === "GET") {
        const found = await runtime.running(pane).then(async ({ folder }) => isAbsolute(folder) ? await named.find(await files.reach(folder, folder), searchParams.get("named") ?? "") : []).catch(() => null);
        return found ? Response.json({ files: found } satisfies NamedFiles) : failure(404, "not_found", `Nobody knows the files of ${pane}`);
      }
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
      if (what === "aside") {
        const given = AsideQuestion.safeParse(await request.json().catch(() => null));
        if (given.success) return asides.ask(pane, given.data, access, done);
        done?.();
        return failure(400, "invalid", "This is no question");
      }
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
function events(list: List, until: Until | undefined, types: boolean, limits: { wanted: boolean; shown: () => boolean }): Response {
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
  let shown = limits.shown();
  const all = (): Event => ({ ...only(list.all(), shown = limits.shown()), ...!types && { watch: true } }) as Event;
  /** Undone at the end, or at once where the end came first. */
  const atEnd = (stop: () => void): void => { if (open) ends.push(stop); else stop(); };
  const tell = (text: () => string): void => {
    if (!open) return;
    due = text;
    wake();
  };
  const body = new ReadableStream<Uint8Array>({
    async start(stream) {
      const pulse = setInterval(() => {
        // somebody turned it on or off for all: nothing of that is news of the list
        if (!due) tell(shown === limits.shown() ? () => ":\n\n" : () => line(all()));
      }, PULSE_MS);
      atEnd(() => clearInterval(pulse));
      if (until) atEnd(until(() => { if (open) stream.close(); end(); }));
      atEnd(await list.listen((event) => tell(due || event.type === "all" ? () => line(all()) : () => line(only(event, shown))), limits.wanted));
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

/** The same without the accounts, where they are not `shown`. */
function only(event: Event, shown: boolean): Event {
  if (shown) return event;
  return event.type === "all" ? { ...event, entities: event.entities.filter(({ kind }) => kind !== "limit") } : { ...event, put: event.put.filter(({ kind }) => kind !== "limit"), gone: event.gone.filter((key) => !key.startsWith("limit:")) };
}

const line = (event: Event): string => `data: ${JSON.stringify(event)}\n\n`;
