import { expect, it } from "bun:test";
import { withTestServer } from "../server-test-helpers.ts";

it("lets nobody into /v1 without signing in, nor from another page, and answers a path it does not have in JSON", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const signedIn = { authorization: "Bearer secret" };
  expect((await ask("/v1/events")).status).toBe(401);
  expect((await ask("/v1/nothing")).status).toBe(401);
  expect((await ask("/v1/nothing", { headers: signedIn })).status).toBe(404);
  expect((await ask("/v1/panes/p/message", { method: "POST", headers: { ...signedIn, origin: "https://elsewhere.example" } })).status).toBe(403);
  const events = await ask("/v1/events", { headers: signedIn });
  expect([events.status, events.headers.get("content-type")]).toEqual([200, "text/event-stream"]);
  const { value } = await events.body!.getReader().read();
  expect(new TextDecoder().decode(value)).toContain('data: {"type":"all","entities":[{"kind":"pc"');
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
  expect(await first(whole, signedIn)).toEqual({ type: "here", typed: null, goes_on: false });
}));
