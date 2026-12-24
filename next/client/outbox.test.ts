import { afterEach, expect, it } from "bun:test";
import { upload } from "./outbox.ts";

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
