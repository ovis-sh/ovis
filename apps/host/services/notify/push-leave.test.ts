import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentStatus, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { handClock, watchPushes } from "./alert-clock.fake.ts";
import { startFakePushService, type FakePushService } from "./push.fake.ts";
import { createPushService } from "./push.ts";

/** Alerts around a window in use: held while somebody is there, told once they left, and not told of what they read. */

function pane(paneId: string, status: AgentStatus, title = "claude"): HerdrPane {
  return { pane_id: paneId, agent_status: status, terminal_title: title, focused: false, revision: 0, tab_id: "t1", terminal_id: `term_${paneId}`, workspace_id: "w1" };
}

let stateDir: string;
let fake: FakePushService;
let pushes: ReturnType<typeof watchPushes>;
beforeEach(async () => { stateDir = mkdtempSync(join(tmpdir(), "ovis-push-")); fake = await startFakePushService(); pushes = watchPushes(); });
afterEach(async () => { pushes.stop(); await fake.stop(); rmSync(stateDir, { recursive: true, force: true }); });

const MINUTE = 60_000;
const ALL = { input: true, done: "always", error: true } as const;

/** One device that wants every alert, a pane at work and a window in use, on a clock moved by hand. */
function desk(options: Partial<Parameters<typeof createPushService>[0]> = {}) {
  const at = { inUse: true };
  const clock = handClock(() => pushes.over());
  const hooks: string[] = [];
  const push = createPushService({
    loopbackHttp: true, stateDir, clock, inUse: () => at.inUse,
    webhook: { prefs: () => ALL, wants: () => true, generation: () => 0, send: ({ kind, current }) => { if (current?.() !== false) hooks.push(kind); } },
    ...options,
  });
  push.subscribe(fake.subscription, ALL);
  push.seed([pane("w1:p1", "working")]);
  const received = async (count: number): Promise<string[]> => {
    const deadline = Date.now() + 5_000;
    while (fake.received.length < count && Date.now() < deadline) await Bun.sleep(5);
    return fake.received.map(({ payload }) => payload.body);
  };
  return { push, clock, at, hooks, received };
}
/** What makes each kind of alert, and what it says. */
const KINDS = {
  question: ["waiting for your input", (push: ReturnType<typeof desk>["push"]) => push.onStatus("w1:p1", "blocked")],
  finish: ["work finished", (push: ReturnType<typeof desk>["push"]) => push.onStatus("w1:p1", "done")],
  error: ["stopped on an error", async (push: ReturnType<typeof desk>["push"]) => { await push.onStatus("w1:p1", "idle"); await push.onFailed("w1:p1"); }],
  ended: ["terminal ended", (push: ReturnType<typeof desk>["push"]) => push.onEnded("w1:p1")],
  "terminals lost": ["all terminals stopped, likely out of memory", (push: ReturnType<typeof desk>["push"]) => push.onTerminalsLost()],
} as const;

describe("an alert while somebody is at a window", () => {
  it.each(Object.entries(KINDS))("a %s goes out about ten seconds after they left, to the phone and to chat", async (_kind, [body, happens]) => {
    const { push, clock, at, hooks, received } = desk();
    await happens(push);
    await clock.to(20_000);
    expect(fake.received).toEqual([]);
    expect(hooks).toEqual([]);
    at.inUse = false;
    await clock.to(29_000);
    expect(fake.tries).toBe(0);
    await clock.to(34_000);
    expect(await received(1)).toEqual([body]);
    expect(hooks).toHaveLength(1);
    await clock.to(60 * MINUTE);
    expect(fake.tries).toBe(1);
  });

  it.each([["question", 1], ["finish", 1], ["error", 1], ["ended", 0], ["terminals lost", 0]] as const)("a %s goes out %d time(s) after five minutes of a window in use all along", async (kind, times) => {
    const { push, clock, hooks, received } = desk();
    await KINDS[kind][1](push);
    await clock.to(5 * MINUTE - 1);
    expect(fake.tries).toBe(0);
    await clock.to(60 * MINUTE);
    expect(await received(times)).toEqual(times === 1 ? [KINDS[kind][0]] : []);
    expect([fake.tries, hooks.length]).toEqual([times, times]);
  });

  it("an error is not told once the agent works again", async () => {
    const { push, clock, at } = desk();
    await KINDS.error[1](push);
    await clock.to(20_000);
    await push.onStatus("w1:p1", "working");
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(fake.tries).toBe(0);
  });

  it.each(["ended", "terminals lost"] as const)("%s is told though the runtime was replaced meanwhile: it is still so", async (kind) => {
    const { push, clock, at, received } = desk();
    await KINDS[kind][1](push);
    push.resetLocal();
    at.inUse = false;
    await clock.to(MINUTE);
    expect(await received(1)).toEqual([KINDS[kind][0]]);
  });

  it("a terminal's end is not told over what the next program in its pane asks", async () => {
    const { push, clock, at, received } = desk();
    await push.onEnded("w1:p1");
    await push.onStatus("w1:p1", "working");
    await push.onStatus("w1:p1", "blocked");
    await clock.to(20_000);
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(await received(1)).toEqual(["waiting for your input"]);
    expect(fake.tries).toBe(1);
  });
});

describe("a finish that was read", () => {
  const LEFT_IN_FRONT = { shown: false, marked: false };
  const SHOWN = { shown: true, marked: false };

  it.each(["local", "pc-2"])("is not told once somebody brought it into view (PC %s)", async (machineId) => {
    const { push, clock, at, hooks } = desk();
    push.seed([pane("w1:p1", "working")], machineId);
    await push.onStatus("w1:p1", "done", machineId);
    push.finishRead("w1:p1", SHOWN, machineId);
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect([fake.tries, hooks.length]).toEqual([0, 0]);
  });

  it("says nothing of another pane, of the same number on another PC, or of a question", async () => {
    const { push, clock, at, received } = desk();
    push.seed([pane("w1:p2", "working"), pane("w1:p3", "working")]);
    push.seed([pane("w1:p1", "working")], "pc-2");
    await push.onStatus("w1:p1", "done");
    await push.onStatus("w1:p2", "done");
    await push.onStatus("w1:p3", "blocked");
    await push.onStatus("w1:p1", "done", "pc-2");
    push.finishRead("w1:p1", SHOWN);
    push.finishRead("w1:p3", SHOWN);
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(await received(3)).toHaveLength(3);
    expect(new Set(fake.received.map(({ payload }) => `${payload.machine_id ?? "local"} ${payload.pane_id}`))).toEqual(new Set(["local w1:p2", "local w1:p3", "pc-2 w1:p1"]));
  });

  // herdr-core is told that the finish is seen, and says idle a moment later: that must not decide it either
  it.each([["Herdr 1", false], ["herdr-core", true]] as const)("is told to whoever pressed Enter and walked away with the pane in front (%s)", async (_runtime, marked) => {
    const { push, clock, at, received } = desk();
    await push.onStatus("w1:p1", "done");
    push.finishRead("w1:p1", { shown: false, marked });
    if (marked) await push.onStatus("w1:p1", "idle");
    await clock.to(MINUTE);
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(await received(1)).toEqual(["work finished"]);
    expect(fake.tries).toBe(1);
  });

  it.each([["Herdr 1", false], ["herdr-core", true]] as const)("is not told to whoever watched it finish and left later (%s)", async (_runtime, marked) => {
    const { push, clock, at } = desk();
    await push.onStatus("w1:p1", "done");
    push.finishRead("w1:p1", { shown: false, marked });
    if (marked) await push.onStatus("w1:p1", "idle");
    await clock.to(3 * MINUTE);
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(fake.tries).toBe(0);
  });

  const LEFT = false, BACK = true;
  it.each([
    ["with nobody at any window as it finished", false, [BACK, LEFT], []],
    ["after they had left the pane in front", true, [LEFT, BACK, LEFT], []],
    ["unless they only left", true, [LEFT], ["work finished"]],
  ] as const)("is not told to whoever was at a window again and left before the alert was due, %s", async (_when, inUse, windows, told) => {
    const { push, clock, at, received } = desk();
    at.inUse = inUse;
    await push.onStatus("w1:p1", "done");
    push.finishRead("w1:p1", LEFT_IN_FRONT);
    await clock.to(3_000);
    for (const now of windows) { at.inUse = now; push.windowsChanged(); }
    await clock.to(60 * MINUTE);
    expect(await received(told.length)).toEqual([...told]);
    expect(fake.tries).toBe(told.length);
  });

  /** Whether the chat webhook would still send, some time after somebody brought the finish into view and left. */
  async function chatAfterReading(happens: (push: ReturnType<typeof desk>["push"]) => Promise<void>): Promise<(boolean | undefined)[]> {
    const tries: (() => boolean)[] = [];
    const { push, clock, at } = desk({ webhook: { prefs: () => ALL, wants: () => true, generation: () => 0, send: ({ current }) => { tries.push(current!); } } });
    at.inUse = false;
    await happens(push);
    await clock.to(MINUTE);
    const before = tries.map((current) => current());
    at.inUse = true;
    push.finishRead("w1:p1", SHOWN);
    at.inUse = false;
    return [...before, ...tries.map((current) => current())];
  }

  it.each([["Herdr 1", false], ["herdr-core", true]] as const)("is not sent to chat again once it was brought into view (%s)", async (_runtime, marked) => {
    expect(await chatAfterReading(async (push) => {
      await push.onStatus("w1:p1", "done");
      push.finishRead("w1:p1", { shown: false, marked });
      if (marked) await push.onStatus("w1:p1", "idle");
    })).toEqual([true, false]);
  });

  it("leaves an error's message to chat alone", async () => {
    expect(await chatAfterReading(KINDS.error[1])).toEqual([true, true]);
  });

  it("is not told when it was read in the Herdr app, which says idle by itself", async () => {
    const { push, clock, at } = desk();
    await push.onStatus("w1:p1", "done");
    await push.onStatus("w1:p1", "idle");
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(fake.tries).toBe(0);
  });

  it("leaves the next finish of the pane alone", async () => {
    const { push, clock, at, received } = desk();
    await push.onStatus("w1:p1", "done");
    push.finishRead("w1:p1", LEFT_IN_FRONT);
    await push.onStatus("w1:p1", "working");
    await push.onStatus("w1:p1", "done");
    await clock.to(3 * MINUTE);
    at.inUse = false;
    await clock.to(60 * MINUTE);
    expect(await received(1)).toEqual(["work finished"]);
  });
});

describe("what the push service is told of an alert", () => {
  it("wakes a sleeping phone for a question, an error and terminals that all stopped, and drops a finish after an hour", async () => {
    const { push, clock, at, received } = desk();
    at.inUse = false;
    const told: [string, string | null, number][] = [];
    for (const [index, [, happens]] of Object.values(KINDS).entries()) {
      push.seed([pane("w1:p1", "working")]);
      await push.onStatus("w1:p1", "working");
      await happens(push);
      await clock.to((index + 1) * MINUTE);
      await received(index + 1);
      const { payload, urgency, ttl } = fake.received[index]!;
      told.push([payload.body, urgency, ttl / 3_600]);
    }
    expect(told).toEqual([
      ["waiting for your input", "high", 12], ["work finished", "normal", 1], ["stopped on an error", "high", 12],
      ["terminal ended", "normal", 12], ["all terminals stopped, likely out of memory", "high", 12],
    ]);
  });

  /** The Topic each push came with, by the pane it is for. */
  async function topics(endpoints: readonly string[], alerts: readonly [string, AgentStatus][], state = stateDir) {
    const seen: { path: string; topic: string | null }[] = [];
    const service = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) { seen.push({ path: new URL(request.url).pathname, topic: request.headers.get("topic") }); return new Response(null, { status: 201 }); } });
    const clock = handClock(() => push.settled());
    const push = createPushService({ loopbackHttp: true, stateDir: state, clock, timing: { short: 0, long: 0, longTurn: 0 } });
    try {
      for (const path of endpoints) push.subscribe({ ...fake.subscription, endpoint: `http://127.0.0.1:${service.port}${path}` }, ALL);
      let at = 0;
      for (const [paneId, status] of alerts) {
        push.seed([pane(paneId, "working")]);
        await push.onStatus(paneId, "working");
        await push.onStatus(paneId, status);
        await clock.to(at += 1);
      }
    } finally { await service.stop(true); }
    return seen;
  }

  it("lets a newer alert of a pane replace the older one a sleeping browser has not fetched", async () => {
    const seen = await topics(["/push/a"], [["w1:p1", "blocked"], ["w1:p1", "done"], ["w1:p1", "blocked"], ["w1:p2", "done"]]);
    const [first, second, third, other] = seen.map(({ topic }) => topic);
    expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect([second, third]).toEqual([first!, first!]);
    expect(other).not.toBe(first!);
  });

  it("gives four panes a Topic and the fifth none: Google keeps no more, and would drop a question at random", async () => {
    const panes = ["w1:p1", "w1:p2", "w1:p3", "w1:p4", "w1:p5", "w1:p1"];
    const seen = (await topics(["/push/a"], panes.map((paneId) => [paneId, "blocked"]))).map(({ topic }) => topic);
    expect(new Set(seen.slice(0, 4)).size).toBe(4);
    expect(seen[4]).toBeNull();
    expect(seen[5]).toBe(seen[0]!);
  });

  it("names no pane two services could compare, and gives none to the phone app's relay, where all PCs share four", async () => {
    const seen = await topics(["/push/a", "/push/b", `/v1/push/${"c".repeat(22)}`], [["w1:p1", "blocked"]]);
    const of = (path: string) => seen.find((one) => one.path.startsWith(path))!.topic;
    expect(of("/push/a")).not.toBe(of("/push/b"));
    expect(of("/v1/push/")).toBeNull();
  });
});
