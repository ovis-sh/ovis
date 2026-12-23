import { spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join as path } from "node:path";
import { createServer } from "../../apps/host/index.ts";
import { startFakePushService } from "../../apps/host/services/notify/push.fake.ts";
import { Telemetry } from "../../apps/host/services/telemetry.ts";
import { UsageService } from "../../apps/host/services/usage/usage.ts";
import { maker, type Need } from "./needs.ts";
import { misfit, type Shape, shapeOf } from "./shape.ts";
import { buildWorld, type World } from "./world.ts";

/** The clients people still have: the oldest app in a store, and the last three releases. */
export const SHIPPED = ["0.4.20", "0.5.17", "0.5.18", "0.5.19"] as const;

/** One line of a recording: what the client did, or what came to it. Names in braces stand for what differs from run to run. */
export type Line =
  /** the part of the visit that begins; `asks`: here Claude Code asks its question */
  | { step: string; asks?: true }
  /** a request, and its answer: a shape, the names of a stream's events with theirs, or the type and length of what is neither */
  | { request: string; headers?: Record<string, string>; body?: unknown; status: number; answer: Answer }
  /** the WebSocket, by its address, until it is closed: a client that is open gets no alerts */
  | { opened: string }
  | { closed: true }
  | { sent: Record<string, unknown> }
  /** a WebSocket message that came during the step */
  | { came: string; shape: Shape }
  | { pushed: Shape };
export type Answer = { json: Shape } | { events: Record<string, Shape> } | { content: string; bytes: number };
export type Request = Extract<Line, { request: string }>;

/** The made-up PC with today's host on it. */
export interface Pc {
  origin: string;
  world: World;
  need: (name: Need) => Promise<string>;
  /** the endpoint of a browser's subscription, and what was pushed to it */
  push: Awaited<ReturnType<typeof startFakePushService>>;
  /** what of this run is known by a name */
  names(): Record<string, string>;
  stop(): Promise<void>;
}

export async function openPc(distDir?: string): Promise<Pc> {
  const undo: (() => unknown)[] = [];
  const stop = async (): Promise<void> => {
    const failed: unknown[] = [];
    for (const back of undo.splice(0).reverse()) try { await back(); } catch (error) { failed.push(error); }
    if (failed.length > 0) throw new AggregateError(failed, "The made-up PC did not close");
  };
  try { return { ...await openedPc(distDir, undo), stop }; } catch (error) { await stop(); throw error; }
}

async function openedPc(distDir: string | undefined, undo: (() => unknown)[]): Promise<Omit<Pc, "stop">> {
  const root = mkdtempSync(path(os.tmpdir(), "ovis-old-"));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const world = await buildWorld(path(root, "home"), undo);
  const bin = path(world.home, "bin");
  // no GitHub account and no tailnet, whatever the machine has that this runs on
  for (const name of ["gh", "tailscale"]) { writeFileSync(path(bin, name), "#!/bin/sh\nexit 1\n"); chmodSync(path(bin, name), 0o755); }
  // nor a browser of its own that an agent could use
  const kept = Object.fromEntries(["HOME", "PATH", "CLAUDE_CONFIG_DIR", "OVIS_CHROME_PATH", "OVIS_HERDR_BIN", "GIT_ALLOW_PROTOCOL"].map((name) => [name, process.env[name]]));
  undo.push(() => { for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  // homedir() does not read process.env: without this the host would see this account's own files
  const home = spyOn(os, "homedir").mockReturnValue(world.home);
  undo.push(() => home.mockRestore());
  // and no internet: git clones from its own disk alone, and this host asks nobody outside
  const herdr = process.env["OVIS_HERDR_BIN"] || Bun.which("herdr") || "";
  Object.assign(process.env, { HOME: world.home, PATH: `${bin}:/usr/bin:/bin`, OVIS_CHROME_PATH: path(bin, "none"), OVIS_HERDR_BIN: herdr, GIT_ALLOW_PROTOCOL: "file" });
  delete process.env["CLAUDE_CONFIG_DIR"];
  const outside = globalThis.fetch;
  undo.push(() => { globalThis.fetch = outside; });
  globalThis.fetch = Object.assign(async (input: string | URL | globalThis.Request, init?: RequestInit) => {
    const { hostname } = new URL(input instanceof globalThis.Request ? input.url : input);
    if (hostname !== "127.0.0.1") throw new TypeError(`This PC has no internet (${hostname})`);
    return await outside(input, init);
  }, { preconnect: outside.preconnect });
  const push = await startFakePushService();
  undo.push(() => push.stop());
  mkdirSync(path(root, "state"));
  const host = createServer({
    hostname: "127.0.0.1", port: 0, token: "", tailscaleOwner: null, stateDir: path(root, "state"), usage: new UsageService(undefined, []),
    telemetry: new Telemetry({ stateDir: path(root, "state"), version: "0.0.0", env: {}, fetch: globalThis.fetch }), pushLoopbackHttp: true, alertTiming: { short: 1_000 }, ...(distDir === undefined ? {} : { distDir }),
  });
  undo.push(() => host.stop());
  const origin = `http://127.0.0.1:${host.port}`;
  const made = maker(world, origin);
  // from here on it knows its terminals, as a PC does that somebody opens
  const blind = await soon(async () => await made.need("lifetime").then(() => null, String));
  if (blind) throw new Error(`The host does not see its terminals: ${blind}`);
  return {
    origin, world, push, need: made.need,
    names: () => ({ ...world.names, ...made.made(), home: world.home, push: push.subscription.endpoint, push_key: push.subscription.keys.p256dh, push_auth: push.subscription.keys.auth }),
  };
}

/** The words of this run in place of their names; what nothing has made yet is made now. */
async function fill(text: string, pc: Pc, stream: string, as: (value: string) => string = (value) => value): Promise<string> {
  const known: Record<string, string> = { ...pc.world.names, ...pc.names(), stream };
  const words = new Map<string, string>();
  for (const [whole, name] of text.matchAll(/\{([a-z_]+)\}/g)) words.set(whole, as(name === "prompt" || !(name! in known) ? await pc.need(name as Need) : known[name!]!));
  return text.replace(/\{[a-z_]+\}/g, (whole) => words.get(whole)!);
}

/** What came: JSON, the first event of each type in a stream, or only what kind of thing it was and how long. */
type Found = { json: unknown } | { events: Record<string, unknown> } | { content: string; bytes: number };

/** Of a stream it reads two seconds, or until `wanted` came. */
export async function found(response: Response, wanted: readonly string[] = []): Promise<Found> {
  const content = (response.headers.get("content-type") ?? "").split(";")[0]!;
  if (content === "application/json") return { json: await response.json() };
  if (content !== "text/event-stream") return { content, bytes: (await response.arrayBuffer()).byteLength };
  const events: Record<string, unknown> = {};
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const end = Date.now() + (wanted.length > 0 ? PATIENCE_MS : 2_000);
  for (let rest = ""; Date.now() < end && !(wanted.length > 0 && wanted.every((type) => type in events));) {
    const read = await Promise.race([reader.read(), Bun.sleep(end - Date.now())]);
    if (!read || read.done) break;
    const parts = (rest + read.value).split("\n\n");
    rest = parts.pop()!;
    for (const data of parts.flatMap((part) => /^data: ?(.*)$/m.exec(part)?.[1] ?? [])) {
      const event = JSON.parse(data) as { type: string };
      events[event.type] ??= event;
    }
  }
  await reader.cancel().catch(() => undefined);
  return { events };
}

export function answerOf(came: Found): Answer {
  if ("json" in came) return { json: shapeOf(came.json) };
  return "events" in came ? { events: Object.fromEntries(Object.entries(came.events).map(([type, event]) => [type, shapeOf(event)])) } : came;
}

/** What `came` lacks of what was recorded, or null. */
function lack(recorded: Answer, came: Found): string | null {
  if ("content" in recorded) return JSON.stringify(came) === JSON.stringify(recorded) ? null : `the answer is ${JSON.stringify(came).slice(0, 80)}, not ${JSON.stringify(recorded)}`;
  if ("json" in recorded) return "json" in came ? misfit(recorded.json, came.json) : "the answer is no JSON";
  if (!("events" in came)) return "the answer is no stream";
  return Object.entries(recorded.events).map(([type, shape]) => misfit(shape, came.events[type], type)).find((fault) => fault !== null) ?? null;
}

/** The messages that are answered, and with what. */
export const ANSWERS: Record<string, string> = {
  ping: "pong", attach: "input-ready", watch: "watch-data", submit: "submit-result", insert: "insert-result", secret: "secret-result", "pending-action": "pending-result", "task-lookup": "task-receipt",
};
/** Sends a message, and waits for its answer where it has one, as the next message may build on it. A refusal has another name. */
export async function send(socket: WebSocket, message: Record<string, unknown>, came: () => Iterable<string>): Promise<void> {
  const before = [...came()].length;
  socket.send(JSON.stringify(message));
  const answer = ANSWERS[message["type"] as string];
  for (const end = Date.now() + 2_000; answer && Date.now() < end && ![...came()].slice(before).some((type) => type === answer || type === "error");) await Bun.sleep(25);
}
/** How long something may take that is to come by itself. */
const PATIENCE_MS = 10_000;
async function soon(check: () => string | null | Promise<string | null>, patience = PATIENCE_MS): Promise<string | null> {
  for (const end = Date.now() + patience; ; await Bun.sleep(100)) {
    const fault = await check();
    if (fault === null || Date.now() > end) return fault;
  }
}

/** Does again what the recording has, line by line, and answers what does not fit any more. */
export async function play(lines: readonly Line[], pc: Pc): Promise<string[]> {
  const faults: string[] = [];
  const frames: Record<string, unknown>[] = [];
  let socket: WebSocket | undefined;
  // what comes by itself may have come while the step before was still at work
  let [step, before, since, pushedBefore, stream] = ["", 0, 0, 0, ""];
  const say = (what: string, fault: string | null): void => { if (fault !== null) faults.push(`${step}: ${what}: ${fault}`); };
  const filled = async <T>(value: T): Promise<T> => value === undefined ? value : JSON.parse(await fill(JSON.stringify(value), pc, stream)) as T;
  // where much is broken already, the rest is not worth the wait
  const inTime = (check: () => string | null | Promise<string | null>): Promise<string | null> => soon(check, faults.length < 3 ? PATIENCE_MS : 500);
  /** One of those fits, or what each lacks. */
  const oneFits = (shape: Shape, those: () => unknown[]): Promise<string | null> => inTime(() => {
    const all = those().map((one) => misfit(shape, one));
    return all.includes(null) ? null : [...new Set(all)].join("; ") || "it never came";
  });

  for (const line of lines) {
    if ("opened" in line) {
      before = since = frames.length;
      socket = new WebSocket(pc.origin.replace("http", "ws") + line.opened);
      socket.addEventListener("message", ({ data }) => {
        const frame = JSON.parse(data as string) as { type: string; flow?: { stream_id: string } };
        stream = frame.flow?.stream_id ?? stream;
        frames.push(frame);
      });
      await new Promise((resolve, reject) => { socket!.addEventListener("open", resolve); socket!.addEventListener("close", reject); });
    } else if ("closed" in line) {
      socket!.close();
    } else if ("step" in line) {
      step = line.step;
      [before, since] = [since, frames.length];
      pushedBefore = pc.push.received.length;
      if (line.asks) await pc.world.ask();
    } else if ("sent" in line) {
      if (line.sent["type"] === "pty-ack") say("pty-ack", await inTime(() => stream === "" ? "no output came" : null));
      await send(socket!, await filled(line.sent), () => frames.map(({ type }) => type as string));
    } else if ("request" in line) {
      const [method, address] = (await fill(line.request, pc, stream, encodeURIComponent)).split(" ") as [string, string];
      const [body, answer] = [await filled(line.body), await filled(line.answer)];
      const ask = async (): Promise<string | null> => {
        const response = await fetch(new URL(address, pc.origin), {
          method, headers: line.headers ?? {},
          ...(body === undefined ? {} : { body: typeof (body as { base64?: unknown }).base64 === "string" ? Buffer.from((body as { base64: string }).base64, "base64") : JSON.stringify(body) }),
        });
        const came = await found(response, "events" in answer ? Object.keys(answer.events) : []);
        return response.status === line.status ? lack(answer, came) : `HTTP ${response.status}, not ${line.status}: ${JSON.stringify(came).slice(0, 200)}`;
      };
      // a read may be a moment early; what changes something is asked once
      say(line.request, method === "GET" ? await inTime(ask) : await ask());
    } else if ("came" in line) {
      const shape = await filled(line.shape);
      const from = before;
      say(line.came, await oneFits(shape, () => frames.slice(from).filter(({ type }) => type === line.came)));
    } else {
      const from = pushedBefore;
      say("the alert", await oneFits(line.pushed, () => pc.push.received.slice(from).map(({ payload }) => payload)));
    }
  }
  socket?.close();
  return faults;
}
