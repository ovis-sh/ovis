import { afterEach, describe, expect, it } from "bun:test";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { Stage } from "../testing/pane-harness.ts";
import type { ServerAnswer } from "./ovis-server.ts";
import { RETRY_MS, writeGate } from "./write-gate.ts";

/** A server whose gate answers only when the test says: each admission asked, and the tickets told as gone. */
function heldServer() {
  const asked: { terminal: string; core: string; screen: string; answer: (answer: ServerAnswer<{ readonly ticket: string }>) => void }[] = [];
  const gone: string[] = [];
  const waiting: (() => void)[] = [];
  const server = {
    admitWrite: (terminal: string, core: string, screen: string) => new Promise<ServerAnswer<{ readonly ticket: string }>>((answer) => {
      asked.push({ terminal, core, screen, answer });
      for (const told of waiting.splice(0)) told();
    }),
    written: async (ticket: string): Promise<ServerAnswer<true>> => { gone.push(ticket); return { ok: true, value: true }; },
  };
  /** settles once the gate asked for an admission */
  const asking = () => new Promise<void>((told) => waiting.push(told));
  return { asked, gone, server, asking };
}

const admitted = (ticket: string): ServerAnswer<{ readonly ticket: string }> => ({ ok: true, value: { ticket } });

describe("the screen's write gate", () => {
  it("holds a terminal's writes until the PC admitted them, then hands them in the order sent and tells the ticket as gone", async () => {
    const { asked, gone, server, asking } = heldServer();
    const gate = writeGate({ server, core: async () => "c1", now: () => 0, screen: "s1" });
    const log: string[] = [];
    const asked1 = asking();
    const last = new Promise<void>((done) => {
      gate.send("t1", () => log.push("a"));
      gate.send("t1", () => log.push("b"));
      gate.send("t1", () => { log.push("c"); done(); });
    });
    await asked1;
    expect([log, asked.map(({ terminal, core, screen }) => `${terminal} ${core} ${screen}`)]).toEqual([[], ["t1 c1 s1"]]);
    asked[0]!.answer(admitted("7"));
    await last;
    expect([log, gone]).toEqual([["a", "b", "c"], ["7"]]);
  });

  it("lets the writes go when the PC does not admit them, and for RETRY_MS every write goes at once before the PC is asked again", async () => {
    let now = 0;
    const asked: string[] = [];
    const server = {
      admitWrite: async (terminal: string): Promise<ServerAnswer<{ readonly ticket: string }>> => { asked.push(terminal); return { ok: false, code: "core_not_served", message: "" }; },
      written: async (): Promise<ServerAnswer<true>> => ({ ok: true, value: true }),
    };
    const gate = writeGate({ server, core: async () => "c1", now: () => now });
    const log: string[] = [];
    await new Promise<void>((done) => gate.send("t1", () => { log.push("a"); done(); }));
    gate.send("t1", () => log.push("b"));
    expect([log, asked]).toEqual([["a", "b"], ["t1"]]);
    now += RETRY_MS;
    const later = new Promise<void>((done) => gate.send("t1", () => { log.push("c"); done(); }));
    expect(log).toEqual(["a", "b"]);
    await later;
    expect([log, asked]).toEqual([["a", "b", "c"], ["t1", "t1"]]);
  });
});

const stages: Stage[] = [];
afterEach(async () => {
  for (const stage of stages.splice(0)) await stage.close();
});

describe("a pane's writes at the PC's write gate", () => {
  it("a keystroke and an automatic reply each wait for their own admission before their bytes reach the core", async () => {
    const core = new FakeHcCore();
    const stage = new Stage(core);
    stages.push(stage);
    const t = core.spawn().address;
    const { asked, gone, server, asking } = heldServer();
    const screen = await stage.screen({ gate: writeGate({ server, core: async () => "c1", now: () => stage.clock.now, screen: "s1" }) });
    screen.panes.focus(t);
    await stage.live(screen, [t, 80, 24]);

    const typed = asking();
    expect(screen.type("x")).toEqual([{ sent: true }]);
    await typed;
    await stage.settle();
    expect([screen.sent(t), asked.map(({ terminal }) => terminal)]).toEqual([[], [t]]);
    asked[0]!.answer(admitted("1"));
    await stage.settle();
    expect([screen.sent(t), gone]).toEqual([["DATA 78"], ["1"]]);

    // a query the pane's emulator answers: the reply is nobody's typing, but a write into the pane all the same
    const replied = asking();
    core.program(t).output("\x1b[5n");
    await replied;
    await stage.settle();
    expect([screen.sent(t), asked.map(({ terminal }) => terminal)]).toEqual([["DATA 78"], [t, t]]);
    asked[1]!.answer(admitted("2"));
    await stage.settle();
    expect([screen.sent(t), gone]).toEqual([["DATA 78", "AUTOMATIC_INPUT 1b5b306e"], ["1", "2"]]);
  });
});
