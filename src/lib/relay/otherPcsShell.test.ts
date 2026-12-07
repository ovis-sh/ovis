import { expect, it } from "bun:test";
import type { Machine } from "../../../shared/machines.ts";
import type { EventSourceLike } from "../transport.ts";
import { keepRosterFeed } from "./otherPcsShell.ts";

const local: Machine = { id: "local", name: "Desk", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };

it("reads the roster of a PC that refuses its event stream (an account-joined device's local_only), until the stream opens", async () => {
  const source: EventSourceLike & { readyState: number } = { readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener: () => {}, close: () => {} };
  const reads: string[] = [];
  const said: string[] = [];
  const rosters: string[][] = [];
  let tick: (() => void) | null = null;
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const stop = keepRosterFeed({
    openEventSource: () => source,
    fetch: async (input) => { reads.push(String(input)); return Response.json({ machines: [local] }); },
  }, {
    opened: () => { said.push("opened"); }, lost: () => { said.push("lost"); }, closed: () => { said.push("closed"); },
    message: (event) => { const wire = JSON.parse(event.data) as { type: string; machines: Machine[] }; rosters.push(wire.machines.map((machine) => machine.name)); },
  }, 5_000, (run) => { tick = run; return () => { tick = null; }; });

  source.readyState = 2;
  source.onerror?.(new Event("error"));
  await settle();
  expect(reads).toEqual(["/api/machines?compact_agents=1"]);
  expect(said).toEqual(["closed", "opened"]);
  expect(rosters).toEqual([["Desk"]]);
  tick!();
  await settle();
  expect(rosters).toEqual([["Desk"], ["Desk"]]);
  source.readyState = 1;
  source.onopen?.(new Event("open"));
  expect(tick).toBeNull();
  expect(said).toEqual(["closed", "opened", "opened"]);
  stop();
});
