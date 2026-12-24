import { expect, it } from "bun:test";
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
