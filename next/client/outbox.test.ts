import { afterEach, expect, it } from "bun:test";
import { type Attached, Outbox, type Sent } from "./outbox.ts";
import { uploadTo } from "./upload.ts";

Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await server?.stop(true); });

const FILE = 100_000;
const attached = (name = "a b.png"): Attached => ({ name, file: new File([new Uint8Array(FILE)], name) });
const message = (text: string, files: Attached[]): Sent["what"] => ({ kind: "message", text, files, conversation: null, after: null });

/** A PC that takes files in pieces, once `takes` lets it, and types what it is told. */
function pc(outbox: Outbox, takes: (at: number) => void = () => {}): { url: string; typed: (Sent | undefined)[] } {
  const typed: (Sent | undefined)[] = [];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname, searchParams } = new URL(request.url), at = Number(searchParams.get("at"));
    if (pathname.endsWith("/message")) {
      const { request: id } = await request.json() as { request: string };
      typed.push(outbox.items().find((sent) => sent.request === id));
      return Response.json({ request: id, result: "delivered" });
    }
    const there = at + (await request.arrayBuffer()).byteLength;
    if (searchParams.has("at")) takes(at);
    return Response.json({ there, ...there === FILE && { path: "/kept" } });
  } });
  return { url: server.url.origin, typed };
}

it("sends a file to an Ovis from before the pieces as a whole", async () => {
  const asked: string[] = [], file = attached();
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname } = new URL(request.url), { byteLength } = await request.arrayBuffer();
    asked.push(`${pathname} ${byteLength}`);
    return pathname === "/files" ? Response.json({ path: "/kept" }) : new Response("", { status: 404 });
  } });
  expect(await uploadTo(server.url.origin, [file], "of-one-file", () => true, () => {})).toBe(true);
  expect(file.path).toBe("/kept");
  expect(asked).toEqual(["/pieces 0", "/files 100000"]);
});

it("gives up a file of which no piece goes through, though the PC answers", async () => {
  let pieces = 0;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ url }) => new URL(url).searchParams.has("at") ? (pieces++, new Response("", { status: 503 })) : Response.json({ there: 0 }) });
  expect(await uploadTo(server.url.origin, [attached()], "of-one-file", () => pieces < 9, () => {})).toBe(null);
  expect(pieces).toBe(2);
});

it("says how far the files are until the words go, which nobody can take back", async () => {
  const outbox = await Outbox.open(), far: (number | undefined)[] = [], { url, typed } = pc(outbox);
  outbox.subscribe(() => { far.push(outbox.items()[0]?.far); });
  await outbox.send(url, "p", message("look", [attached("a.png"), attached("b.png")]));
  expect(typed).toMatchObject([{ state: "sending", far: undefined, went: true }]);
  expect(far.filter((now) => now !== undefined)).toEqual([0, 8, 40, 50, 50, 58, 90, 100]);
  expect(outbox.items()[0]).toMatchObject({ state: "delivered" });
});

it("sends no more of what another tab has settled, and leaves it so", async () => {
  const outbox = await Outbox.open(), { url, typed } = pc(outbox, (at) => { if (at === 0) outbox.recorded({ ...outbox.items()[0]!, settled: 1 }, "entry"); });
  await outbox.send(url, "p", message("first", [attached()]));
  // goes once the one before it is done with
  await outbox.send(url, "p", message("second", []));
  expect(outbox.items()).toMatchObject([{ state: "delivered", entry: "entry" }, { state: "delivered" }]);
  expect(typed).toHaveLength(1);
});
