import { expect, it, spyOn } from "bun:test";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { PendingInputs } from "../panes/pending-input.ts";
import { claude, collectorSnapshot, handlers, useStatusFixtures } from "./status.fake.ts";

/**
 * What the status hub does at the two places it is cut along (CUTS 8.3 unit 3): the read of herdr's snapshot
 * (rawSnapshot, behind the client, delivery and collector snapshots) and the collector's handlers. Each case keeps the
 * whole trace of one run in order, so a step that moves, drops out or reads stale state shows as a changed line.
 */
const { hub } = useStatusFixtures();

function traced() {
  const trace: string[] = [];
  const pending = new PendingInputs<unknown, unknown>(() => {});
  for (const method of ["baseline", "status", "forget"] as const) {
    const original = (pending[method] as (...args: unknown[]) => unknown).bind(pending);
    spyOn(pending, method).mockImplementation(((...args: unknown[]) => { trace.push(`pending.${method} ${args.slice(0, 2).join(" ")}`); return original(...args); }) as never);
  }
  const h = hub(undefined, pending, (paneId) => { trace.push(`drain ${paneId}`); }, undefined, undefined, {
    observeHookAgent: (paneId, agent) => { trace.push(`hook-agent ${paneId} ${agent}`); },
    paneVacated: (paneId) => { trace.push(`vacated ${paneId}`); },
  });
  const send = h.client.send.bind(h.client);
  spyOn(h.client, "send").mockImplementation((encoded: string) => {
    const frame = JSON.parse(encoded) as { type: string; pane_id?: string; agent_status?: string; from?: string; to?: string };
    trace.push(["frame", frame.type, frame.pane_id ?? frame.from, frame.to, frame.agent_status].filter(Boolean).join(" "));
    return send(encoded);
  });
  return { h, trace };
}

const pane = (id: string, agent: string | null, agent_status: string, terminal = id) =>
  ({ ...claude, pane_id: id, terminal_id: terminal, agent, agent_status, ...(agent === "claude" ? {} : { agent_session: undefined }) });
const shown = (panes: readonly { pane_id: string; agent?: string | null; agent_status: string }[]) => panes.map((read) => [read.pane_id, read.agent, read.agent_status]);

it("learns each pane's agent from every read, client, delivery or collector, and forgets a pane a read no longer shows", async () => {
  const { h, trace } = traced();
  h.herdrSays(pane("w1:p1", "claude", "idle"));
  expect(shown((await h.status.clientSnapshot()).panes)).toEqual([["w1:p1", "claude", "idle"]]);
  trace.push("-- client read");
  h.herdrSays();
  expect((await h.status.clientSnapshot()).panes).toEqual([]);
  trace.push("-- client read of none");
  h.herdrSays(pane("w1:p1", "codex", "idle"));
  expect(shown((await h.status.deliverySnapshot()).panes)).toEqual([["w1:p1", "codex", "idle"]]);
  trace.push("-- delivery read");
  h.herdrSays(pane("w1:p2", "claude", "working"));
  expect(shown((await collectorSnapshot()).panes as HerdrPane[])).toEqual([["w1:p2", "claude", "working"]]);
  trace.push("-- collector read");
  expect(trace).toEqual([
    "hook-agent w1:p1 claude",
    "frame pane-status w1:p1 idle",
    "pending.status w1:p1 idle",
    "drain w1:p1",
    "-- client read",
    "-- client read of none",
    "hook-agent w1:p1 codex",
    "-- delivery read",
    "hook-agent w1:p2 claude",
    "pending.status w1:p2 working",
    "drain w1:p2",
    "frame pane-status w1:p2 working",
    "-- collector read",
  ]);
});

it("learns nothing from a read a pane closed under, nor from one the hub stopped under, and learns the pane again from the next read", async () => {
  const { h, trace } = traced();
  h.herdrSays(pane("w1:p2", "claude", "working"));
  const answerClosed = await h.heldSnapshot();
  handlers.onPaneClosed("w1:p2");
  await answerClosed();
  trace.push("-- read a pane closed under");
  await collectorSnapshot();
  trace.push("-- next read");
  const answerStopped = await h.heldSnapshot();
  h.status.collector.stop();
  await answerStopped();
  trace.push("-- read the hub stopped under");
  expect(trace).toEqual([
    "pending.forget w1:p2",
    "vacated w1:p2",
    "-- read a pane closed under",
    "hook-agent w1:p2 claude",
    "-- next read",
    "-- read the hub stopped under",
  ]);
});

it("answers each collector event with the queue's gate before its drain, in the order the events came", async () => {
  const { h, trace } = traced();
  const [p1, p2] = [pane("w1:p1", "claude", "idle", "t1"), pane("w1:p2", "codex", "working", "t2")];
  h.herdrSays(p1, p2);
  // the second pane's status came after this snapshot was read: the queue has the newer reading, and nothing is drained
  handlers.onBaseline([p1, p2], new Set(["w1:p2"]));
  trace.push("-- baseline");
  handlers.onStatus("w1:p1", "working", "claude");
  trace.push("-- status");
  handlers.onResync([{ ...p1, agent_status: "idle" }, { ...p2, agent_status: "idle" }] as never, new Set(), Date.now());
  trace.push("-- resync");
  handlers.onPaneMoved("w1:p2", "w1:p3", "idle");
  trace.push("-- moved");
  // one lost holder is told once, however many of its terminals report it
  handlers.onHolderLost();
  handlers.onHolderLost();
  trace.push("-- holder lost twice");
  handlers.onStructureChange();
  trace.push("-- structure");
  (handlers as unknown as { onFocus: (paneId: string, passing: boolean) => void }).onFocus("w1:p1", false);
  trace.push("-- focus");
  handlers.onPaneClosed("w1:p1");
  trace.push("-- closed");
  handlers.onPaneEnded("w1:p3");
  trace.push("-- ended");
  expect(trace).toEqual([
    "pending.baseline w1:p1 idle",
    "drain w1:p1",
    "-- baseline",
    "hook-agent w1:p1 claude",
    "pending.status w1:p1 working",
    "drain w1:p1",
    "frame pane-status w1:p1 working",
    "-- status",
    "pending.baseline w1:p1 done",
    "drain w1:p1",
    "pending.baseline w1:p2 idle",
    "drain w1:p2",
    "-- resync",
    "vacated w1:p2",
    "frame pane-moved w1:p2 w1:p3",
    "-- moved",
    "frame terminals-lost",
    "-- holder lost twice",
    "frame session-changed",
    "-- structure",
    "frame session-changed",
    "frame pane-focused w1:p1",
    "pending.status w1:p1 idle",
    "drain w1:p1",
    "frame pane-status w1:p1 idle",
    "-- focus",
    "pending.forget w1:p1",
    "vacated w1:p1",
    "-- closed",
    "pending.forget w1:p3",
    "vacated w1:p3",
    "frame pane-exited w1:p3",
    "-- ended",
  ]);
  expect(h.held).toEqual([{ paneId: "w1:p1", code: "pane_not_found" }, { paneId: "w1:p3", code: "pane_not_found" }]);
  expect(h.alerts).toEqual(["working", "idle"]);
});
