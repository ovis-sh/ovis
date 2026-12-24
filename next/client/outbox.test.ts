import { afterEach, expect, it } from "bun:test";
import { Outbox, type Sent, upload } from "./outbox.ts";

Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await server?.stop(true); });

it("sends a file to an Ovis from before the pieces as a whole", async () => {
  const asked: string[] = [];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname } = new URL(request.url), { byteLength } = await request.arrayBuffer();
    asked.push(`${pathname} ${byteLength}`);
    return pathname === "/files" ? Response.json({ path: "/kept" }) : new Response("", { status: 404 });
  } });
  expect(await upload(server.url.origin, { name: "a b.png", file: new File([new Uint8Array(100_000)], "a b.png") }, "of-one-file", () => true, () => {})).toBe("/kept");
  expect(asked).toEqual(["/pieces 65536", "/files 100000"]);
});

it("says how far the files are only until the words go, which nobody can take back", async () => {
  const outbox = await Outbox.open(), far: (number | undefined)[] = [];
  let then: Sent | undefined;
  outbox.subscribe(() => { far.push(outbox.items()[0]?.far); });
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname, searchParams } = new URL(request.url), at = Number(searchParams.get("at")), size = Number(searchParams.get("size"));
    if (pathname.endsWith("/message")) {
      then = outbox.items()[0];
      return Response.json({ request: then!.request, result: "delivered" });
    }
    const there = at + (await request.arrayBuffer()).byteLength;
    return Response.json({ there, ...there === size && { path: "/kept" } });
  } });
  const file = new File([new Uint8Array(100_000)], "a.png");
  await outbox.send(server.url.origin, "p", { kind: "message", text: "look", conversation: null, after: null, files: [{ name: file.name, file }] });
  expect(then).toMatchObject({ state: "sending", far: undefined });
  expect(far).toContain(65);
  expect(outbox.items()[0]).toMatchObject({ state: "delivered" });
}, 10_000);
