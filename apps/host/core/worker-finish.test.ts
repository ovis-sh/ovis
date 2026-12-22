import { describe, expect, it } from "bun:test";

import { isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import type { Delegation, DelegationState } from "../../../packages/protocol/delegation.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import { handClock } from "../services/notify/alert-clock.fake.ts";
import { HEARD_WITHIN_MS, WorkerFinishes } from "./worker-finish.ts";

/** Whose finish it is, told by the tasks, their reports, what is typed and the panes' statuses. */

const LEAD = "w1:p1", WORKER = "w1:p2", OTHER = "w1:p3";

function bench() {
  const statuses = new Map<string, AgentStatus>([[LEAD, "working"]]);
  const listed = new Map<string, Delegation>();
  const said: string[] = [];
  const clock = handClock();
  const workers: WorkerFinishes = new WorkerFinishes({
    atWork: (paneId) => isAgentBusy(statuses.get(paneId) ?? "idle"),
    changed: (paneId) => { said.push(`${paneId} ${workers.alertOf(paneId) ?? "anybody's"}`); },
    after: (ms, run) => clock.after(ms, run),
  });
  const is = (paneId: string, ...next: AgentStatus[]): void => {
    for (const status of next) { statuses.set(paneId, status); workers.observe({ type: "pane-status", pane_id: paneId, agent_status: status }); }
  };
  const task = (id: string, state: DelegationState, about: Partial<Delegation> = {}): void => {
    listed.set(id, { id: `send-${id}`, task_id: id, from: LEAD, from_agent: "claude", to: WORKER, to_agent: "claude", summary: "review", created_at: 0, updated_at: 0, ...listed.get(id), ...about, state });
    workers.tasks([...listed.values()]);
  };
  /** The worker's turn as Claude's goes: the report is in, then it rests, and the task ends in the same frame. */
  const works = (id: string, { reports = true, about = {} }: { reports?: boolean; about?: Partial<Delegation> } = {}): void => {
    task(id, "accepted", about);
    const pane = about.to ?? WORKER;
    is(pane, "working");
    if (reports) workers.reported(id);
    task(id, "unknown");
    is(pane, "done");
  };
  return { workers, clock, said, is, task, works, of: (paneId: string) => workers.alertOf(paneId) };
}

describe("the finish of a worker", () => {
  it("is told to the agent that gave the task, while that one is at work", () => {
    const { works, of } = bench();
    works("t1");
    expect(of(WORKER)).toBe("told");
  });

  it("waits for that agent to go back to work, and is told to it then", () => {
    const { is, works, of, said } = bench();
    is(LEAD, "done");
    works("t1");
    expect(of(WORKER)).toBe("held");
    is(LEAD, "working");
    expect(of(WORKER)).toBe("told");
    expect(said).toEqual([`${WORKER} held`, `${WORKER} told`, `${LEAD} long`]);
  });

  it("is anybody's once that agent has not gone back to work for five minutes", async () => {
    const { is, works, of, clock, said } = bench();
    is(LEAD, "done");
    works("t1");
    await clock.to(HEARD_WITHIN_MS - 1);
    expect(of(WORKER)).toBe("held");
    await clock.to(HEARD_WITHIN_MS);
    expect(of(WORKER)).toBeUndefined();
    expect(said.at(-1)).toBe(`${WORKER} anybody's`);
    // that it goes to work later is about something else
    is(LEAD, "working");
    expect([of(WORKER), of(LEAD), clock.waiting()]).toEqual([undefined, undefined, 0]);
  });

  it.each([
    ["no report came", (b: ReturnType<typeof bench>) => { b.works("t1", { reports: false }); }],
    ["a shell gave the task, and no agent", (b: ReturnType<typeof bench>) => { b.works("t1", { about: { from_agent: null } }); }],
    ["it is a message to another pane and no task", (b: ReturnType<typeof bench>) => { b.workers.tasks([{ id: "d1", from: LEAD, from_agent: "claude", to: WORKER, to_agent: "claude", summary: "hi", state: "accepted", created_at: 0, updated_at: 0 }]); b.is(WORKER, "working", "done"); }],
    ["the agent that gave the task is gone", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.left(LEAD); }],
    ["that agent was gone before the report", (b: ReturnType<typeof bench>) => { b.task("t1", "accepted"); b.is(WORKER, "working"); b.workers.left(LEAD); b.workers.reported("t1"); b.task("t1", "unknown"); b.is(WORKER, "done"); }],
    ["another agent or conversation is in the pane", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.left(WORKER); }],
    ["the runtime was replaced", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.clear(); }],
    ["Ovis started after the task", (b: ReturnType<typeof bench>) => { b.task("t1", "unknown"); b.workers.reported("t1"); b.is(WORKER, "working", "done"); }],
    ["somebody typed into it while it worked", (b: ReturnType<typeof bench>) => { b.task("t1", "accepted"); b.is(WORKER, "working"); b.workers.typed(WORKER); b.workers.reported("t1"); b.task("t1", "unknown"); b.is(WORKER, "done"); }],
    ["it is of a turn after the task's, that nobody asked for", (b: ReturnType<typeof bench>) => { b.works("t1"); b.is(WORKER, "working", "done"); }],
    ["it is of a turn somebody asked for after the task's", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.typed(WORKER); b.is(WORKER, "working", "done"); }],
  ])("is anybody's when %s", (_when, happens) => {
    const b = bench();
    happens(b);
    expect(b.of(WORKER)).toBeUndefined();
  });

  it("stays the task's when somebody answered what it asked", () => {
    const { workers, task, is, of } = bench();
    task("t1", "accepted");
    is(WORKER, "working", "blocked");
    workers.typed(WORKER);
    is(WORKER, "working");
    workers.reported("t1");
    task("t1", "unknown");
    is(WORKER, "done");
    expect(of(WORKER)).toBe("told");
  });

  it("stays the task's until the next turn when somebody types after it", () => {
    const { workers, works, of } = bench();
    works("t1");
    workers.typed(WORKER);
    expect(of(WORKER)).toBe("told");
  });

  it("is the task's after all when the report comes in a turn of its own", () => {
    const { workers, works, is, of } = bench();
    works("t1", { reports: false });
    is(WORKER, "working");
    workers.reported("t1");
    is(WORKER, "done");
    expect(of(WORKER)).toBe("told");
  });

  it("is the next task's once one was given, and anybody's when that one brings no report", () => {
    const { works, of } = bench();
    works("t1");
    works("t2", { reports: false });
    expect(of(WORKER)).toBeUndefined();
    works("t3");
    expect(of(WORKER)).toBe("told");
  });

  it("goes along when herdr gives either pane another ID", async () => {
    const { workers, is, works, of, clock } = bench();
    is(LEAD, "done");
    works("t1");
    workers.observe({ type: "pane-moved", from: WORKER, to: "w2:p1" });
    workers.observe({ type: "pane-moved", from: LEAD, to: "w2:p2" });
    expect([of(WORKER), of("w2:p1")]).toEqual([undefined, "held"]);
    is("w2:p2", "working");
    expect([of("w2:p1"), of("w2:p2")]).toEqual(["told", "long"]);
    await clock.to(2 * HEARD_WITHIN_MS);
    expect(of("w2:p1")).toBe("told");
  });

  it("is held no longer than five minutes at a new ID either", async () => {
    const { workers, is, works, of, clock } = bench();
    is(LEAD, "done");
    works("t1");
    workers.observe({ type: "pane-moved", from: WORKER, to: "w2:p1" });
    await clock.to(HEARD_WITHIN_MS);
    expect(of("w2:p1")).toBeUndefined();
  });
});

describe("the finish of the agent that gave the tasks", () => {
  it("speaks for its workers once every task is in, and its next one for itself", () => {
    const { is, task, works, of } = bench();
    task("t2", "accepted", { to: OTHER });
    works("t1");
    is(LEAD, "done");
    expect(of(LEAD)).toBeUndefined();
    is(LEAD, "working");
    works("t2", { about: { to: OTHER } });
    is(LEAD, "done");
    expect(of(LEAD)).toBe("long");
    is(LEAD, "working", "done");
    expect(of(LEAD)).toBeUndefined();
  });

  it("speaks for the one that reported once no other works on, though the book still lists the other's task", () => {
    const { workers, task, is, works, of } = bench();
    task("t2", "accepted", { to: OTHER });
    is(OTHER, "working");
    works("t1");
    expect([of(WORKER), of(LEAD)]).toEqual(["told", undefined]);
    // it rests without a report, and its task ends only later
    is(OTHER, "done");
    is(LEAD, "done");
    expect([of(OTHER), of(LEAD)]).toEqual([undefined, "long"]);
    task("t2", "unknown");
    workers.status(LEAD, "done");
    expect(of(LEAD)).toBe("long");
  });

  it("does not wait for a task that ended without a report", () => {
    const { is, works, of } = bench();
    works("t1");
    works("t2", { reports: false, about: { to: OTHER } });
    is(LEAD, "done");
    expect(of(LEAD)).toBe("long");
  });

  it("is told to the agent above it when it is a worker itself", () => {
    const { is, works, of } = bench();
    is(OTHER, "working");
    works("t1", { about: { from: OTHER } });
    expect([of(WORKER), of(OTHER)]).toEqual(["told", "long"]);
    works("t2", { about: { to: OTHER } });
    expect([of(WORKER), of(OTHER), of(LEAD)]).toEqual(["told", "told", "long"]);
  });
});
