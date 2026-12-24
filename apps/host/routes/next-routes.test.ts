import { expect, it } from "bun:test";
import { relayConnection, relayDevice, relayFixture } from "../relay/test-helpers.ts";
import { withTestServer } from "../server-test-helpers.ts";

it("lets nobody into /v1 without signing in, nor from another page, and answers a path it does not have in JSON", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const signedIn = { authorization: "Bearer secret" };
  expect((await ask("/v1/events")).status).toBe(401);
  expect((await ask("/v1/nothing")).status).toBe(401);
  expect((await ask("/v1/nothing", { headers: signedIn })).status).toBe(404);
  expect((await ask("/v1/panes/p/message", { method: "POST", headers: { ...signedIn, origin: "https://elsewhere.example" } })).status).toBe(403);
  expect(await (await ask("/v1/alerts", { headers: signedIn })).json()).toEqual({ key: expect.stringMatching(/^[\w-]{87}$/) });
  expect((await ask("/v1/alerts", { method: "PUT", headers: signedIn, body: "{}" })).status).toBe(400);
  const events = await ask("/v1/events", { headers: signedIn });
  expect([events.status, events.headers.get("content-type")]).toEqual([200, "text/event-stream"]);
  const { value } = await events.body!.getReader().read();
  expect(new TextDecoder().decode(value)).toContain('data: {"type":"all","entities":[{"kind":"pc"');
}));

it("tells who is let in which devices are new here, and nobody else, nor of another PC", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers });
  const signedIn = { authorization: "Bearer secret" };
  expect((await ask("/v1/notices")).status).toBe(401);
  // on this PC alone nobody else reaches it, and nothing puts another Ovis on it here
  expect(await (await ask("/v1/notices", signedIn)).json()).toEqual({ devices: [] });
  expect((await ask("/pc/other/v1/notices", signedIn)).status).toBe(404);
}));

it("tells who signed in with the token of the devices that were let in since their page was opened", () => withTestServer({ token: "secret", machines: false }, async ({ port, context: { services: { devices } } }) => {
  const told = async (age: number): Promise<unknown[]> => ((await (await fetch(`http://127.0.0.1:${port}/v1/notices?age=${age}`, { headers: { authorization: "Bearer secret", "x-forwarded-for": "203.0.113.9" } })).json()) as { devices: { name: string }[] }).devices.map(({ name }) => name);
  devices.match(devices.pair(devices.startPairing().code, "Pixel", "drive")!.token);
  expect(await told(60_000)).toEqual(["Pixel"]);
  const deadline = Date.now() + 10_000;
  while ((await told(1)).length > 0) {
    if (Date.now() > deadline) throw new Error("a page that was opened after it is still told of it");
    await Bun.sleep(5);
  }
}));

it("connects to a terminal only who is signed in, from its own page and with an address that says who looks", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const signedIn = { authorization: "Bearer secret" };
  const first = (query: string, headers: Record<string, string>) => new Promise<unknown>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/panes/p/terminal${query}`, { headers } as never);
    socket.onmessage = ({ data }) => { resolve(JSON.parse(String(data))); socket.close(); };
    socket.onerror = () => resolve("refused");
  });
  const whole = "?viewer=v&columns=80&rows=24";
  expect(await first(whole, {})).toBe("refused");
  expect(await first(whole, { ...signedIn, origin: "https://elsewhere.example" })).toBe("refused");
  expect(await first("?viewer=v", signedIn)).toBe("refused");
  expect(await first(whole, signedIn)).toEqual({ type: "here", mark: expect.any(String), typed: null, goes_on: false, types: true });
}));

it("tells its news over a WebSocket too, a part for each message, to who is signed in and from its own page", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const signedIn = { authorization: "Bearer secret" };
  /** Its first part, or null where nobody lets it in; `leave` settles once the PC knows that it has gone. */
  const open = (headers: Record<string, string>) => new Promise<{ part: string; leave(): Promise<void> } | null>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/events?reader=r`, { headers } as never), gone = Promise.withResolvers<void>();
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => resolve({ part: new TextDecoder().decode(data as ArrayBuffer), leave: () => { socket.close(); return gone.promise; } });
    socket.onclose = () => { gone.resolve(); resolve(null); };
  });
  expect(await open({})).toBeNull();
  expect(await open({ ...signedIn, origin: "https://elsewhere.example" })).toBeNull();
  const first = await open(signedIn);
  expect(first!.part).toContain('data: {"type":"all","entities":[{"kind":"pc"');
  // and it is the stream of that name, which is told which chats its page shows
  const look = (reader: string) => fetch(`http://127.0.0.1:${port}/v1/look`, { method: "POST", headers: signedIn, body: JSON.stringify({ reader, panes: [] }) }).then(({ status }) => status);
  expect([await look("r"), await look("another")]).toEqual([204, 404]);
  // the page comes again by that name, and only then is the first one known to be over
  const again = await open(signedIn);
  await first!.leave();
  expect(await look("r")).toBe(204);
  await again!.leave();
  expect(await look("r")).toBe(404);
}));

it("connects a phone that comes through the relay to a terminal", async () => {
  const fixture = relayFixture();
  try {
    const phone = await relayConnection(fixture, { websocket: fixture.app.context.services.core.socketHandlers });
    await phone.auth(await relayDevice(fixture));
    const said: unknown = await phone.openSocket("/v1/panes/p/terminal?viewer=v&columns=80&rows=24").until(() => true);
    expect(said).toEqual({ type: "here", mark: expect.any(String), typed: null, goes_on: false, types: true });
  } finally { await fixture.close(); }
});
