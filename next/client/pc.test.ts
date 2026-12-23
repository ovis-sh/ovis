import { afterEach, expect, it, setSystemTime } from "bun:test";
import type { Event, Pane, Pc } from "../protocol/v1.ts";
import { PcConnection, type PcView } from "./pc.ts";

const pane: Pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "shop", folder: "/shop" };
const pc: Pc = { kind: "pc", name: "desk", runtime: "herdr", version: "1", problem: null, workspaces: [] };

let server: ReturnType<typeof Bun.serve> | undefined;
let connection: PcConnection | undefined;
afterEach(async () => { connection?.close(); setSystemTime(); await server?.stop(true); });

const opened = (address: string, retryMs: number) => {
  const pc = connection = new PcConnection(address, retryMs);
  return (wanted: (view: PcView) => boolean) => new Promise<PcView>((resolve) => {
    const look = (): void => { if (wanted(pc.view())) { stop(); resolve(pc.view()); } };
    const stop = pc.subscribe(look);
    look();
  });
};
const line = (event: Event) => `data: ${JSON.stringify(event)}\n\n`;

it("follows the stream, keeps what it knows through a lost connection, and is told afresh by the next", async () => {
  let say!: (text: string) => void, end!: () => void;
  const stream = () => new Response(new ReadableStream({
    start(controller) { say = (text) => controller.enqueue(new TextEncoder().encode(text)); end = () => controller.close(); say(":\n\n"); },
  }));
  const status = (code: number) => () => new Response("", { status: code });
  const answers = [stream, status(502), stream];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (answers.shift() ?? status(401))() });

  const until = opened(server.url.origin, 10);
  while (say === undefined) await Bun.sleep(1);

  // an event may come in pieces, cut anywhere
  const first = line({ type: "all", entities: [pc, pane] });
  say(first.slice(0, 30));
  await Bun.sleep(5);
  say(first.slice(30) + line({ type: "change", put: [{ ...pane, status: "blocked" }], gone: ["pc"] }));
  const blocked = await until(({ entities }) => entities.size === 1);
  expect([...blocked.entities]).toEqual([["pane:p", { ...pane, status: "blocked" }]]);

  end();
  expect((await until((view) => view.connection === "lost")).entities.size).toBe(1);
  const before = say;
  while (say === before) await Bun.sleep(1);
  say(line({ type: "all", entities: [pc] }));
  expect([...(await until((view) => view.connection === "live")).entities.keys()]).toEqual(["pc"]);

  end();
  await until((view) => view.connection === "signed_out");
});

it("connects at once when the page is looked at again, after a failure and after a stream that fell silent", async () => {
  let asked = 0;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => ++asked === 1 ? new Response("", { status: 502 }) : new Response(new ReadableStream({
    start: (controller) => { controller.enqueue(new TextEncoder().encode(line({ type: "all", entities: [{ ...pc, version: String(asked) }] }))); },
  })) });
  // an hour between two tries: whatever connects here was woken
  const until = opened(server.url.origin, 3_600_000);
  const version = (wanted: string) => until(({ connection: now, entities }) => now === "live" && (entities.get("pc") as Pc | undefined)?.version === wanted);
  await until((view) => view.connection === "lost");
  connection!.wake();
  await version("2");
  // it spoke just now
  connection!.wake();
  setSystemTime(Date.now() + 30_000);
  connection!.wake();
  await version("3");
  expect(asked).toBe(3);
});
