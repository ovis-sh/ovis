import { afterEach, beforeEach, expect, it, jest, mock } from "bun:test";
import type { OtherPcCandidate, OtherPcTransport } from "../lib/relay/otherPcs.ts";
import { CarrierDownError } from "../lib/transport.ts";
import { onlyTunnels, type Opens, withTunnel } from "./tunnel.ts";

const PC = "a".repeat(32), saved = { server_id: PC, saved: { deviceId: "d1" } } as OtherPcCandidate, ID = `${PC}.d1`;
const UP = { phase: "connected", path: "lan", ms: 4 }, turn = (): Promise<void> => new Promise((done) => { setImmediate(done); });
const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

/** The phone's own end, as the app has it: `state` is what it says of the line, or null where it does not know the PC. */
let calls: string[], state: object | null, hears: (event: { pc: string; state: string }) => void, door: ReturnType<typeof Bun.serve>, answer: (request: Request) => Response;
const told = (next: object): void => { state = next; hears({ pc: ID, state: says() }); };
const says = (): string => JSON.stringify({ door: `http://127.0.0.1:${door.port}/secret`, ...state });
let page: EventTarget & { hidden: boolean };
const hide = (hidden: boolean): void => { page.hidden = hidden; page.dispatchEvent(new Event("visibilitychange")); };

beforeEach(() => {
  calls = []; state = null; answer = () => new Response("ok");
  door = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => answer(request) });
  page = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { document: page, Capacitor: {
    isNativePlatform: () => true, PluginHeaders: [{ name: "OvisWay" }],
    addListener: (_: string, __: string, listener: typeof hears) => { hears = listener; },
    nativePromise: async (_: string, method: string, options: Record<string, string>) => {
      calls.push([method, ...Object.values(options)].join(" "));
      if (method === "open") { if (!state) throw new Error("unknown"); return { is: says() }; }
      if (method === "keep") state = options["addresses"] === "[]" ? null : { phase: "connecting" };
      return { is: method === "key" ? "the-key" : method === "file" ? `http://127.0.0.1/f${options["path"]!}` : null };
    },
  } });
});
afterEach(async () => { await door.stop(true); for (const name of ["document", "Capacitor"]) Reflect.deleteProperty(globalThis, name); });

/** Once the page holds a tunnel to a PC that was told of this phone after the first `from` calls. */
async function stands(from = 0): Promise<void> {
  const since = (): number => calls.findIndex((call, at) => at >= from && call.startsWith("keep"));
  while (since() < 0 || calls.slice(since()).filter((call) => call.startsWith("open")).length < 2) await turn();
  await turn();
}

/** Once the page has let go of a tunnel so often. */
async function closed(times: number): Promise<void> { while (calls.filter((call) => call === `close ${ID}`).length < times) await turn(); }

/** A PC as it is reached without the tunnel. */
function before(version = "0.6.0", addresses: string[] = ["tc1"]) {
  const file = new TransformStream<Uint8Array, Uint8Array>(), asked: string[] = [], is = { opened: 0, closed: 0, asked, pending: undefined as Promise<void> | undefined, file: file.writable.getWriter() };
  const opens: Opens = () => async () => {
    is.opened++;
    return { route: "relay", server: { version }, close: () => { is.closed++; }, fetch: async (target: string, init?: RequestInit) => {
      asked.push(`${target} ${typeof init?.body === "string" ? init.body : ""}`.trim());
      await is.pending;
      return target === "/v1/way" ? json({ addresses }) : new Response(target === "/v1/file" ? file.readable : "before");
    } } as unknown as OtherPcTransport;
  };
  return { opens, is };
}
const open = (opens: Opens, over = new AbortController(), fatal: (error: unknown) => void = () => {}): Promise<OtherPcTransport> => withTunnel(opens)(() => {})(PC, over.signal, fatal, saved);

it("leaves a browser, and an app without it, as they are", () => {
  const { opens } = before();
  Reflect.deleteProperty(globalThis, "Capacitor");
  expect(withTunnel(opens)).toBe(opens);
});

it("tells a PC its key over the way it has, keeps where it is, and goes over once nobody looks and nothing is on its way", async () => {
  const { opens, is } = before(), left = Promise.withResolvers<unknown>(), pc = await open(opens, undefined, left.resolve);
  while (!calls.some((call) => call.startsWith("keep"))) await turn();
  expect(is.asked).toEqual(['/v1/way {"key":"the-key"}']);
  expect(calls).toContain(`keep ${ID} ["tc1"]`);
  await stands();
  told(UP);
  // the line stands, and somebody looks: this one stays
  const held = Promise.withResolvers<void>();
  is.pending = held.promise;
  const last = pc.fetch("/v1/look", { method: "POST" });
  is.pending = undefined;
  hide(true);
  await turn();
  expect(is.closed).toBe(0);
  const file = await pc.fetch("/v1/file");
  held.resolve();
  await last;
  await turn();
  // nor before what it answers is read to its end
  expect(is.closed).toBe(0);
  const text = file.text();
  await is.file.write(new TextEncoder().encode("all of it"));
  expect(is.closed).toBe(0);
  await is.file.close();
  expect(await text).toBe("all of it");
  expect(await left.promise).toBeInstanceOf(CarrierDownError);
  expect(is.closed).toBe(1);
});

it("says nothing of a key to an Ovis from before it, and stays where a PC knows no such way", async () => {
  const old = before("0.5.18"), off = before("0.6.0");
  await open(old.opens);
  const none: Opens = (away) => async (...of) => Object.assign(await off.opens(away)(...of), { fetch: async (target: string) => { off.is.asked.push(target); return new Response("not found", { status: 404 }); } });
  await open(none);
  while (!off.is.asked.length) await turn();
  await turn();
  expect(old.is.asked).toEqual([]);
  expect(calls.some((call) => call.includes("tc1"))).toBe(false);
});

it("forgets where a PC was to be found that has no such way any more", async () => {
  state = { phase: "connecting", problem: "the PC does not answer" };
  const off = before();
  const none: Opens = (away) => async (...of) => Object.assign(await off.opens(away)(...of), { fetch: async () => new Response("{}", { status: 404 }) });
  await open(none);
  while (state) await turn();
  await turn();
  expect(calls.slice(-2)).toEqual([`keep ${ID} []`, `close ${ID}`]);
});

it("opens it as before where this page may not ask at the door", async () => {
  state = UP;
  const { opens, is } = before();
  answer = () => new Response(null, { status: 404 });
  expect((await open(opens)).route).toBe("relay");
  expect(is.opened).toBe(1);
  // nor once the PC was told of this phone
  await closed(2);
});

it("lets go of a line that went while nobody looked, once somebody has looked for a while, and still takes it where it comes first", async () => {
  state = UP;
  const left = mock();
  await open(before().opens, undefined, left);
  jest.useFakeTimers();
  try {
    hide(true);
    told({ phase: "connecting", problem: "the PC does not answer" });
    jest.advanceTimersByTime(60_000);
    expect(left).not.toHaveBeenCalled();
    hide(false);
    jest.advanceTimersByTime(2_000);
    // another word on it is no line
    told({ phase: "connecting", problem: "it still does not" });
    jest.advanceTimersByTime(500);
    expect(left).toHaveBeenCalledTimes(1);
    expect(calls).not.toContain(`close ${ID}`);
  } finally { jest.useRealTimers(); }
  // and it is opened as before, with no wait for a line that was just down
  const { opens, is } = before(), began = performance.now(), from = calls.length;
  await open(opens);
  expect(is.opened).toBe(1);
  expect(performance.now() - began).toBeLessThan(1_000);
  // until it stands again
  await stands(from);
  told(UP);
  while (!is.closed) { hide(true); await turn(); }
  told({ phase: "connecting" });
  hide(false);
  const waits = open(opens);
  await Bun.sleep(50);
  expect(is.opened).toBe(1);
  told(UP);
  await waits;
});

it("opens a PC it knows by the tunnel alone, and says when what somebody asked for was asked", async () => {
  state = UP;
  const { opens, is } = before(), pc = await open(opens), heads: (string | null)[] = [];
  answer = (request) => { heads.push(`${new URL(request.url).pathname} ${request.headers.has("x-ovis-way-asked")}`); return new Response("ok"); };
  await pc.fetch("/v1/panes");
  await pc.fetch("/v1/panes/p1/answer", { method: "POST", body: "{}" });
  expect(heads).toEqual(["/secret/v1/panes false", "/secret/v1/panes/p1/answer true"]);
  expect([pc.route, pc.answeredRoute, pc.rttMs]).toEqual(["direct", "lan", 4]);
  told({ ...UP, path: "internet" });
  expect([pc.route, pc.answeredRoute]).toEqual(["direct", undefined]);
  await Bun.sleep(0);
  expect(is.opened).toBe(0);
});

it("tells what never left from what may have arrived", async () => {
  state = UP;
  const pc = await open(before().opens), post = { method: "POST" };
  answer = () => new Response(null, { status: 502, headers: { "x-ovis-way-down": "unsent" } });
  expect(await pc.fetch("/v1/panes/p1/answer", post).catch((error: unknown) => error)).toBeInstanceOf(CarrierDownError);
  answer = () => new Response(null, { status: 502, headers: { "x-ovis-way-down": "unsure" } });
  const unsure = await pc.fetch("/v1/panes/p1/answer", post).catch((error: unknown) => error);
  expect(unsure).toBeInstanceOf(TypeError);
  expect(unsure).not.toBeInstanceOf(CarrierDownError);
  // the PC's own word
  answer = () => new Response("no", { status: 502 });
  expect((await pc.fetch("/v1/panes/p1/answer", post)).status).toBe(502);
});

it("opens it as before where the tunnel has a problem, at once, and lets go of the tunnel with the PC", async () => {
  state = { phase: "connecting", problem: "refused" };
  const { opens, is } = before(), over = new AbortController();
  await open(opens, over);
  expect(is.opened).toBe(1);
  over.abort();
  expect(calls).toContain(`close ${ID}`);
  // also of the one that the PC was being asked about meanwhile
  await closed(2);
});

it("takes the tunnel where that comes after the other way has failed, and at once, whenever that is", async () => {
  const left = mock(), refused: Opens = () => async () => { throw new Error("the relay is not reached"); };
  state = { phase: "connecting", problem: "the PC does not answer" };
  expect(await open(refused, undefined, left).catch((error: unknown) => String(error))).toContain("the relay is not reached");
  expect(left).not.toHaveBeenCalled();
  told(UP);
  await turn();
  expect(left).toHaveBeenCalledTimes(1);
});

it("does not take a PC away that was opened anew meanwhile", async () => {
  const { opens, is } = before(), left = mock();
  let ends: (error: Error) => void = () => {};
  await open((away) => async (id, signal, fatal, candidate) => { ends = fatal; return opens(away)(id, signal, fatal, candidate); }, undefined, left);
  await stands();
  ends(new Error("the relay says no"));
  expect(left).toHaveBeenCalledTimes(1);
  told(UP);
  hide(true);
  await turn();
  expect([left.mock.calls.length, is.closed]).toEqual([1, 0]);
});

it("does not wait for a line that is made while the other way stands", async () => {
  state = { phase: "connecting" };
  const { opens, is } = before(), opened = open(opens);
  await turn();
  expect(is.opened).toBe(0);
  told(UP);
  expect((await opened).route).toBe("direct");
  expect(is.opened).toBe(0);
});

it("keeps the keys of the PCs it still has, one for each pairing or sign-in", () => {
  onlyTunnels([saved, { server_id: "b".repeat(32), browser: { signInId: "s1" } } as OtherPcCandidate]);
  expect(calls).toEqual([`only ["${ID}","${"b".repeat(32)}.s1"]`]);
});
