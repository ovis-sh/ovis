import { afterEach, describe, expect, it } from "bun:test";
import type { Channel } from "../../../packages/hc/connection.ts";
import { FRAME_CLOSE } from "../../../packages/hc/connection.ts";
import { FakeHcCore, FEATURES_0_1_17, INPUT_KINDS } from "../../../packages/hc/core.fake.ts";
import { Stage } from "../testing/pane-harness.ts";
import type { ServerAnswer, WriteOutcome } from "./ovis-server.ts";
import { type GateOptions, type InputLoss, writeGate } from "./write-gate.ts";

type Admission = ServerAnswer<{ readonly ticket: string; readonly ttlMs: number }>;

/** A server whose gate answers only when the test says: each admission asked, and each write told as ended. */
function heldServer() {
  const asked: { terminal: string; core: string; screen: string; answer: (answer: Admission) => void }[] = [];
  const told: string[] = [];
  const waiting: { met: () => boolean; go: () => void }[] = [];
  const heard = () => {
    for (const waiter of [...waiting]) if (waiter.met()) { waiting.splice(waiting.indexOf(waiter), 1); waiter.go(); }
  };
  const server = {
    admitWrite: (terminal: string, core: string, screen: string) => new Promise<Admission>((answer) => {
      asked.push({ terminal, core, screen, answer });
      heard();
    }),
    written: async (ticket: string, core: string, screen: string, outcome: WriteOutcome): Promise<ServerAnswer<true>> => {
      told.push(`${ticket} ${core} ${screen} ${outcome}`);
      heard();
      return { ok: true, value: true };
    },
    reportDirect: async (terminal: string, core: string, screen: string): Promise<ServerAnswer<true>> => {
      told.push(`direct ${terminal} ${core} ${screen}`);
      heard();
      return { ok: true, value: true };
    },
  };
  /** settles once `met` holds, checked at each word the gate says to the server (an admission asked, a write told as ended) */
  const when = (met: () => boolean) => new Promise<void>((go) => { if (met()) go(); else waiting.push({ met, go }); });
  return { asked, told, server, when };
}

const admitted = (ticket: string, ttlMs = 2_000): Admission => ({ ok: true, value: { ticket, ttlMs } });

/** A channel that records what reached it, in order. */
function recordingChannel(): { channel: Channel; got: string[] } {
  const got: string[] = [];
  const text = (bytes: Uint8Array | string) => typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
  const channel: Channel = {
    id: 1, automaticInput: true,
    write: (bytes) => { got.push(`data ${text(bytes)}`); },
    writeAutomatic: (bytes) => { got.push(`automatic ${text(bytes)}`); },
    focus: (focused) => { got.push(`focus ${focused ? 1 : 0}`); },
    resize: (cols, rows) => { got.push(`resize ${cols}x${rows}`); },
    credit: () => {}, facts: () => {},
    close: async () => { got.push("close"); },
  };
  return { channel, got };
}

function gate(server: GateOptions["server"], clock = { now: 0 }) {
  const losses: string[] = [];
  const made = writeGate({
    server, core: async () => "c1", now: () => clock.now, online: () => true, barrier: async () => true,
    failed: (terminal: string, loss: InputLoss) => { losses.push(`${terminal} ${loss}`); }, screen: "s1",
  });
  return { gate: made, losses };
}

describe("an attach's outbox at the PC's write gate", () => {
  it("holds the ops until admitted, hands them in order, and tells the write handed once the core has them", async () => {
    const { asked, told, server, when } = heldServer();
    const { gate: g } = gate(server);
    const { channel, got } = recordingChannel();
    const outbox = g.outbox("t1", channel);
    outbox.send({ kind: "resize", cols: 80, rows: 24 }, { kind: "focus", focused: true }, { kind: "data", bytes: "x" });
    await when(() => asked.length === 1);
    // a reply that arrives while the key waits goes under the same admission, after it
    outbox.send({ kind: "automatic", bytes: "r" });
    expect([got, asked.map(({ terminal, core, screen }) => `${terminal} ${core} ${screen}`)]).toEqual([[], ["t1 c1 s1"]]);
    asked[0]!.answer(admitted("k1"));
    await when(() => told.length === 1);
    expect([got, told]).toEqual([["resize 80x24", "focus 1", "data x", "automatic r"], ["k1 c1 s1 handed"]]);
  });

  it("an immediate refusal of a setup the gate does not cover lets the ops go, and the next op asks again", async () => {
    const asked: string[] = [];
    const server = {
      admitWrite: async (terminal: string): Promise<Admission> => { asked.push(terminal); return { ok: false, code: "core_not_served", message: "" }; },
      written: async (): Promise<ServerAnswer<true>> => ({ ok: true, value: true }),
      reportDirect: async (): Promise<ServerAnswer<true>> => ({ ok: true, value: true }),
    };
    const { gate: g, losses } = gate(server);
    const { channel, got } = recordingChannel();
    const outbox = g.outbox("t1", channel);
    outbox.send({ kind: "data", bytes: "a" });
    await outbox.close();
    const again = g.outbox("t1", recordingChannel().channel);
    again.send({ kind: "data", bytes: "b" });
    await again.close();
    expect([got, asked, losses]).toEqual([["data a", "close"], ["t1", "t1"], []]);
  });

  it("an answer that never came (a stalled request) still sends the keys at once, in order, exactly once; the pane is reported unknown and the owner told", async () => {
    const { asked, told, server, when } = heldServer();
    const { gate: g, losses } = gate(server);
    const { channel, got } = recordingChannel();
    const outbox = g.outbox("t1", channel);
    outbox.send({ kind: "data", bytes: "a" });
    await when(() => asked.length === 1);
    outbox.send({ kind: "data", bytes: "b" });
    asked[0]!.answer({ ok: false, code: "no_answer", message: "" });
    await outbox.close();
    expect([got, losses, told]).toEqual([["data a", "data b", "close"], ["t1 ungated"], ["direct t1 c1 s1"]]);
    const again = g.outbox("t1", recordingChannel().channel);
    again.send({ kind: "data", bytes: "b" });
    await when(() => asked.length === 2);
  });

  it("an answer older than its life is given back unused and asked again: no op goes under it", async () => {
    const { asked, told, server, when } = heldServer();
    const clock = { now: 0 };
    const { gate: g } = gate(server, clock);
    const { channel, got } = recordingChannel();
    const outbox = g.outbox("t1", channel);
    outbox.send({ kind: "data", bytes: "a" });
    await when(() => asked.length === 1);
    // the screen consumes its answer 5 s after it asked: the server's bound has passed, the permission is gone
    clock.now = 5_000;
    asked[0]!.answer(admitted("old"));
    await when(() => asked.length === 2);
    expect([got, told]).toEqual([[], ["old c1 s1 unused"]]);
    asked[1]!.answer(admitted("new"));
    await when(() => told.length === 2);
    expect([got, told]).toEqual([["data a"], ["old c1 s1 unused", "new c1 s1 handed"]]);
  });

  it("the attach's CLOSE goes after every op it accepted; a stream the core ended drops what waits and gives the admission back", async () => {
    const { asked, told, server, when } = heldServer();
    const { gate: g, losses } = gate(server);
    const { channel, got } = recordingChannel();
    const outbox = g.outbox("t1", channel);
    outbox.send({ kind: "data", bytes: "a" });
    await when(() => asked.length === 1);
    outbox.send({ kind: "focus", focused: false });
    const closed = outbox.close();
    outbox.send({ kind: "data", bytes: "after close" });
    expect(got).toEqual([]);
    asked[0]!.answer(admitted("k1"));
    await closed;
    expect([got, told]).toEqual([["data a", "focus 0", "close"], ["k1 c1 s1 handed"]]);

    const ending = recordingChannel();
    const gone = g.outbox("t2", ending.channel);
    gone.send({ kind: "data", bytes: "b" });
    await when(() => asked.length === 2);
    gone.ended();
    asked[1]!.answer(admitted("k2"));
    await when(() => told.length === 2);
    expect([ending.got, told[1], losses]).toEqual([[], "k2 c1 s1 unused", ["t2 lost"]]);
  });
});

const stages: Stage[] = [];
afterEach(async () => {
  for (const stage of stages.splice(0)) await stage.close();
});

/** A screen on a fake core whose panes' input waits at a held gate; the program asked for focus reports (mode 1004). */
async function scene(legacy: boolean) {
  const core = new FakeHcCore(legacy ? { version: "0.1.17", features: FEATURES_0_1_17 } : {});
  const stage = new Stage(core);
  stages.push(stage);
  const t = core.spawn().address;
  core.setPaint(t, { body: "\x1b[?1004h" });
  const held = heldServer();
  const screen = await stage.screen({ gate: writeGate({
    server: held.server, core: async () => (await screen.link.hello()).core.id, now: () => stage.clock.now, screen: "s1",
    online: () => screen.link.state.kind === "Online", barrier: () => screen.link.call("machine.list", {}).then(() => true, () => false), failed: () => {},
  }) });
  screen.panes.focus(t);
  return { core, stage, screen, t, ...held };
}
const WITH_CLOSE = [...INPUT_KINDS, FRAME_CLOSE];

describe("a pane's input at the PC's write gate", () => {
  it("on a core without automatic input, the take (FOCUS 1 for mode 1004, then DATA) goes whole once admitted, never before", async () => {
    const { stage, screen, t, asked, told, when } = await scene(true);
    await stage.live(screen, [t, 80, 24]);
    expect(screen.type("x")).toEqual([{ sent: true }]);
    await when(() => asked.length === 1);
    await stage.settle();
    expect([screen.sent(t), asked.map(({ terminal, core }) => `${terminal} ${core}`)]).toEqual([[], [`${t} fake0000`]]);
    asked[0]!.answer(admitted("k1"));
    await when(() => told.length === 1);
    await stage.settle();
    expect([screen.sent(t), told]).toEqual([["FOCUS 1", "DATA 78"], ["k1 fake0000 s1 handed"]]);
    // hidden: the focus-out waits for an admission of its own, and the CLOSE waits behind it
    screen.show();
    await when(() => asked.length === 2);
    await stage.settle();
    expect(screen.sent(t, WITH_CLOSE)).toEqual(["FOCUS 1", "DATA 78"]);
    asked[1]!.answer(admitted("k2"));
    await when(() => told.length === 2);
    await stage.settle();
    expect(screen.sent(t, WITH_CLOSE)).toEqual(["FOCUS 1", "DATA 78", "FOCUS 0", "CLOSE"]);
  });

  it("on a core with automatic input, the focus-in report for mode 1004 waits for its admission too", async () => {
    const { stage, screen, t, asked, told, when } = await scene(false);
    await stage.live(screen, [t, 80, 24]);
    await when(() => asked.length === 1);
    expect(screen.sent(t)).toEqual([]);
    asked[0]!.answer(admitted("k1"));
    await when(() => told.length === 1);
    await stage.settle();
    expect(screen.sent(t)).toEqual(["AUTOMATIC_INPUT 1b5b49"]);
    // hidden: the focus-out report waits for an admission of its own, and the CLOSE waits behind it
    screen.show();
    await when(() => asked.length === 2);
    await stage.settle();
    expect(screen.sent(t, WITH_CLOSE)).toEqual(["AUTOMATIC_INPUT 1b5b49"]);
    asked[1]!.answer(admitted("k2"));
    await when(() => told.length === 2);
    await stage.settle();
    expect(screen.sent(t, WITH_CLOSE)).toEqual(["AUTOMATIC_INPUT 1b5b49", "AUTOMATIC_INPUT 1b5b4f", "CLOSE"]);
  });

  it("a tab switch while a key waits: the key, then the focus-out, reach the core before the attach's CLOSE", async () => {
    const { stage, screen, t, asked, told, when } = await scene(true);
    await stage.live(screen, [t, 80, 24]);
    screen.type("x");
    await when(() => asked.length === 1);
    // the tab no longer holds the pane: it is hidden while its key waits at the gate
    screen.show();
    await stage.settle();
    expect(screen.sent(t, WITH_CLOSE)).toEqual([]);
    asked[0]!.answer(admitted("k1"));
    await when(() => told.length === 1);
    await stage.settle();
    expect([screen.sent(t, WITH_CLOSE), told, asked.length]).toEqual([["FOCUS 1", "DATA 78", "FOCUS 0", "CLOSE"], ["k1 fake0000 s1 handed"], 1]);
  });
});
