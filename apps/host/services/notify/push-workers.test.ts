import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isAgentBusy } from "../../../../packages/protocol/agent-status.ts";
import type { Delegation, DelegationState } from "../../../../packages/protocol/delegation.ts";
import type { AlertPrefs, FinishAlert } from "../../../../packages/protocol/notify-policy.ts";
import type { AgentStatus, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { WorkerFinishes } from "../../core/worker-finish.ts";
import { handClock, watchPushes } from "./alert-clock.fake.ts";
import { startFakePushService, type FakePushService } from "./push.fake.ts";
import { createPushService } from "./push.ts";

/** Agents that work for another agent: their questions and errors are pushed, and their finish is the other's to tell. */

const LEAD = "w1:p0", WORKER = "w1:p1";
const MINUTE = 60_000;
const DEFAULT: AlertPrefs = { input: true, done: "long" };
const EVERY: AlertPrefs = { input: true, done: "always", error: true };

function pane(paneId: string, status: AgentStatus = "working"): HerdrPane {
  return { pane_id: paneId, agent_status: status, terminal_title: paneId, focused: false, revision: 0, tab_id: "t1", terminal_id: `term_${paneId}`, workspace_id: "w1" };
}

let stateDir: string;
let fake: FakePushService;
let pushes: ReturnType<typeof watchPushes>;
beforeEach(async () => { stateDir = mkdtempSync(join(tmpdir(), "ovis-push-")); fake = await startFakePushService(); pushes = watchPushes(); });
afterEach(async () => { pushes.stop(); await fake.stop(); rmSync(stateDir, { recursive: true, force: true }); });

/** One phone and one chat destination with the same choices, on a clock moved by hand. `says`: what each pane says of its finish. */
function phone(prefs: AlertPrefs = EVERY) {
  const says = new Map<string, FinishAlert>();
  const at = { inUse: false };
  const clock = handClock(() => pushes.over());
  const chat: string[] = [];
  const push = createPushService({
    loopbackHttp: true, stateDir, clock, now: () => clock.now(), inUse: () => at.inUse, finishAlert: (machineId, paneId) => says.get(machineId === "local" ? paneId : `${machineId} ${paneId}`),
    webhook: { prefs: () => prefs, wants: () => true, generation: () => 0, destination: () => "chat", send: ({ kind, current }) => { if (current?.() !== false) chat.push(kind); } },
  });
  push.subscribe(fake.subscription, prefs);
  push.seed([pane(WORKER), pane(LEAD)]);
  const told = (): string[] => fake.received.map(({ payload }) => payload.body);
  return { push, clock, says, at, chat, told };
}

describe("a worker's finish", () => {
  it("rings neither phone nor chat while the agent that gave the task goes on with it", async () => {
    const { push, clock, says, told, chat } = phone();
    says.set(WORKER, "told");
    await push.onStatus(WORKER, "done");
    await clock.to(60 * MINUTE);
    expect([told(), chat]).toEqual([[], []]);
  });

  it("waits while that agent has not gone back to work, and rings after five minutes or once it is anybody's", async () => {
    const { push, clock, says, told, chat } = phone();
    says.set(WORKER, "held");
    says.set(LEAD, "held");
    await push.onStatus(WORKER, "done");
    await push.onStatus(LEAD, "done");
    await clock.to(2 * MINUTE);
    expect([told(), chat]).toEqual([[], []]);
    says.delete(LEAD);
    await clock.to(3 * MINUTE);
    expect(fake.received.map(({ payload }) => payload.pane_id)).toEqual([LEAD]);
    await clock.to(5 * MINUTE);
    expect(fake.received.map(({ payload }) => payload.pane_id)).toEqual([LEAD, WORKER]);
    expect(chat).toEqual(["done", "done"]);
    await clock.to(60 * MINUTE);
    expect(told()).toHaveLength(2);
  });

  it("does not ring once that agent goes back to work in time", async () => {
    const { push, clock, says, told, chat } = phone();
    says.set(WORKER, "held");
    await push.onStatus(WORKER, "done");
    await clock.to(4 * MINUTE);
    says.set(WORKER, "told");
    await clock.to(60 * MINUTE);
    expect([told(), chat]).toEqual([[], []]);
  });

  it("is not tried again after a failed push once that agent has it", async () => {
    const { push, clock, says } = phone();
    fake.answerWith(503);
    await push.onStatus(WORKER, "done");
    await clock.to(10_500);
    expect(fake.tries).toBe(1);
    says.set(WORKER, "told");
    fake.answerWith(201);
    await clock.to(60 * MINUTE);
    expect(fake.tries).toBe(1);
  });

  it("rings a device that asked for it, and no other", async () => {
    const { push, clock, says, chat } = phone();
    push.subscribe({ ...fake.subscription, endpoint: `${fake.subscription.endpoint}-2` }, { ...EVERY, workers: true });
    says.set(WORKER, "told");
    await push.onStatus(WORKER, "done");
    await clock.to(60 * MINUTE);
    expect([fake.received.length, chat]).toEqual([1, []]);
  });

  it("goes by what another PC says of its own pane", async () => {
    const { push, clock, says, told } = phone();
    push.seed([pane(WORKER)], "pc-2");
    says.set(`pc-2 ${WORKER}`, "told");
    await push.onStatus(WORKER, "done", "pc-2");
    await clock.to(MINUTE);
    expect(told()).toEqual([]);
    await push.onStatus(WORKER, "done");
    await clock.to(2 * MINUTE);
    expect(told()).toEqual(["work finished"]);
  });
});

it.each(["told", "held"] as const)("a worker whose finish is %s still tells its questions and errors", async (word) => {
  const { push, clock, says, told, chat } = phone();
  says.set(WORKER, word);
  await push.onStatus(WORKER, "blocked");
  await clock.to(MINUTE);
  await push.onStatus(WORKER, "working");
  await push.onStatus(WORKER, "idle");
  await push.onFailed(WORKER);
  await clock.to(2 * MINUTE);
  expect(told()).toEqual(["waiting for your input", "stopped on an error"]);
  expect(chat).toEqual(["input", "error"]);
});

it.each([["told", 0], ["held", 1], [undefined, 1]] as const)("a terminal that ends as its finish is %s rings %d time(s)", async (word, times) => {
  const { push, clock, told, chat } = phone();
  await push.onEnded(WORKER, "local", word);
  await clock.to(MINUTE);
  expect([told().length, chat.length]).toEqual([times, times]);
});

it.each([["long", 1], [undefined, 0]] as const)("a turn of a few seconds that ends as %s rings %d time(s) where only long ones do", async (word, times) => {
  const { push, clock, says, told, chat } = phone(DEFAULT);
  await push.onStatus(LEAD, "idle");
  await push.onStatus(LEAD, "working");
  await clock.to(5_000);
  if (word) says.set(LEAD, word);
  await push.onStatus(LEAD, "done");
  await clock.to(60 * MINUTE);
  expect([told().length, chat.length]).toEqual([times, times]);
});

/**
 * An hour of ten agents: a coordinator gives nine workers four tasks of 12 minutes each, 18 s apart. Every second task
 * asks something and is answered a minute later. Each worker reports as it finishes, and its terminal ends a minute
 * after its last task. The coordinator finishes 93 s after the last report of a round. Until then it waits for the
 * reports, which counts as work, or it is at rest and goes on three seconds after the last one.
 */
describe("an hour of ten agents", () => {
  async function hour(prefs: AlertPrefs, { waits = true, reports = true } = {}): Promise<Record<string, number>> {
    const status = new Map<string, AgentStatus>();
    const { push, clock, says, told } = phone(prefs);
    const listed = new Map<string, Delegation>();
    const workers: WorkerFinishes = new WorkerFinishes({
      atWork: (paneId) => isAgentBusy(status.get(paneId) ?? "idle"), after: (ms, run) => clock.after(ms, run),
      changed: (paneId) => { const word = workers.alertOf(paneId); if (word) says.set(paneId, word); else says.delete(paneId); },
    });
    const is = async (paneId: string, next: AgentStatus): Promise<void> => {
      status.set(paneId, next);
      workers.observe({ type: "pane-status", pane_id: paneId, agent_status: next });
      await push.onStatus(paneId, next);
    };
    const task = (id: string, to: string, state: DelegationState): void => {
      listed.set(id, { id, task_id: id, from: LEAD, from_agent: "claude", to, to_agent: "claude", summary: id, created_at: 0, updated_at: 0, state });
      workers.tasks([...listed.values()]);
    };
    const events: { at: number; run: () => Promise<void> }[] = [];
    const at = (seconds: number, run: () => Promise<void>): void => { events.push({ at: seconds * 1000, run }); };
    push.seed(Array.from({ length: 10 }, (_, index) => pane(`w1:p${index}`, "idle")));
    for (let worker = 1; worker <= 9; worker += 1) for (let round = 0; round < 4; round += 1) {
      const id = `w1:p${worker}`, name = `${round}-${worker}`;
      const start = (round * 15 + worker * 0.3) * 60;
      at(start, async () => { task(name, id, "accepted"); await is(id, "working"); });
      if (round % 2 === 0) { at(start + 300, () => is(id, "blocked")); at(start + 360, async () => { workers.typed(id); await is(id, "working"); }); }
      at(start + 720, async () => { if (reports) workers.reported(name); task(name, id, "unknown"); await is(id, "done"); });
      if (round === 3) at(start + 780.5, async () => { const word = says.get(id); workers.left(id); await push.onEnded(id, "local", word); });
    }
    for (let round = 0; round < 4; round += 1) { at(round * 900 + (waits ? 200 : 885), () => is(LEAD, "working")); at(round * 900 + 975, () => is(LEAD, "done")); }
    for (const event of events.sort((a, b) => a.at - b.at)) { await clock.to(event.at); await event.run(); }
    await clock.to(90 * MINUTE);
    const count: Record<string, number> = { all: told().length };
    for (const { payload } of fake.received) {
      const kind = `${payload.pane_id === LEAD ? "coordinator" : "worker"} ${payload.kind}`;
      count[kind] = (count[kind] ?? 0) + 1;
    }
    return count;
  }

  it("rings for the questions and the coordinator's finishes", async () => {
    expect(await hour(DEFAULT)).toEqual({ all: 22, "worker input": 18, "coordinator done": 4 });
  });

  it("also rings for the terminals that end before a coordinator at rest goes on", async () => {
    expect(await hour(DEFAULT, { waits: false })).toEqual({ all: 27, "worker input": 18, "worker ended": 5, "coordinator done": 4 });
  });

  const BEFORE = { all: 67, "worker input": 18, "worker done": 36, "worker ended": 9, "coordinator done": 4 };
  it.each([
    ["on a device that asks for it", { ...DEFAULT, workers: true }, {}], ["and the coordinator is at rest", { ...DEFAULT, workers: true }, { waits: false }],
    ["for tasks without a report", DEFAULT, { reports: false }],
  ] as const)("rings for everything, as it did before, %s", async (_when, prefs, how) => {
    expect(await hour(prefs, how)).toEqual(BEFORE);
  });
});
