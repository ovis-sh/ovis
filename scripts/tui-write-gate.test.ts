/**
 * The Ovis TUI's writes through the PC's write gate, wired as they run: the screen's own client (ovis-server.ts), gate
 * (write-gate.ts) and pane machine on a fake hc core, and the server's route, screen writes, input ledger and typing
 * lease gate, with nothing in between but the request the client sends. What the core received is read off its log.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { FakeHcCore } from "../packages/hc/core.fake.ts";
import type { LeaseServerFrame } from "../packages/protocol/typing-lease.ts";
import { handleScreenRequest } from "../apps/host/routes/screen-routes.ts";
import { InputLedger, screenWriter, type Writer } from "../apps/host/terminal/input-ledger.ts";
import { ScreenWrites, type ScreenOutcome } from "../apps/host/terminal/screen-writes.ts";
import { LEASE_MARGIN_MS, LEASE_TTL_MS, type LeaseClock, TypingLeases } from "../apps/host/terminal/typing-lease.ts";
import { ovisServer } from "../apps/tui/core/ovis-server.ts";
import { writeGate } from "../apps/tui/core/write-gate.ts";
import { Stage } from "../apps/tui/testing/pane-harness.ts";

/** The server's clock, moved by the test: its timers run when it passes their time. */
function serverClock(): LeaseClock & { advance(ms: number): void } {
  let at = 0;
  const due: { at: number; run: () => void; live: boolean }[] = [];
  return {
    now: () => at,
    after: (ms, run) => { const timer = { at: at + ms, run, live: true }; due.push(timer); return () => { timer.live = false; }; },
    advance(ms) {
      at += ms;
      for (const timer of due.filter((each) => each.live && each.at <= at).sort((a, b) => a.at - b.at)) {
        timer.live = false;
        timer.run();
      }
    },
  };
}

const stages: Stage[] = [];
afterEach(async () => {
  for (const stage of stages.splice(0)) await stage.close();
});

/**
 * A screen and a server on one fake core, a browser holding the pane's typing lease. `stall`: every admission the screen
 * asks for times out on its way (the server never sees it); its other requests reach the server.
 */
async function wired(stall = false) {
  const core = new FakeHcCore();
  const stage = new Stage(core);
  stages.push(stage);
  const t = core.spawn().address;
  const clock = serverClock();
  const leases = new TypingLeases(clock);
  const ledger = new InputLedger(leases);
  const handOff = ledger.handOff.bind(ledger);
  const writers: Writer[] = [];
  ledger.handOff = (paneId, writer) => { writers.push(writer); return handOff(paneId, writer); };
  const writes = new ScreenWrites(ledger, clock, leases);
  const outcomes: ScreenOutcome[] = [];
  const settledOutcome: (() => void)[] = [];
  const written = writes.written.bind(writes);
  writes.written = async (ticket, screen, coreId, outcome) => {
    const ended = await written(ticket, screen, coreId, outcome);
    outcomes.push(outcome);
    for (const go of settledOutcome.splice(0)) go();
    return ended;
  };
  // the server's own line to the same core names it as the screen's does
  const deps = { writes, core: async () => (await screen.link.hello()).core.id };
  const server = ovisServer("http://127.0.0.1:7421", async (url, init) => {
    const path = new URL(url).pathname;
    if (stall && path === "/api/screen/write") throw new DOMException("The operation timed out.", "TimeoutError");
    return (await handleScreenRequest(new Request(url, init), path, true, deps))!;
  });
  const screen = await stage.screen({ gate: writeGate({
    server, core: async () => (await screen.link.hello()).core.id, now: () => stage.clock.now, screen: "s1",
    online: () => screen.link.state.kind === "Online", barrier: () => screen.link.call("machine.list", {}).then(() => true, () => false), failed: () => {},
  }) });
  screen.panes.focus(t);
  await stage.live(screen, [t, 80, 24]);

  const frames: LeaseServerFrame[] = [];
  let revoked: () => void = () => {};
  const revoke = new Promise<void>((go) => { revoked = go; });
  let endedLease: () => void = () => {};
  const leaseEnded = new Promise<void>((go) => { endedLease = go; });
  const browser = (frame: LeaseServerFrame) => {
    frames.push(frame);
    if (frame.type === "lease-revoke") revoked();
    if (frame.type === "lease-end") endedLease();
  };
  leases.request(t, "browser", browser);
  const grant = frames[0];
  if (grant?.type !== "lease-grant") throw new Error(`the browser was not granted: ${JSON.stringify(grant)}`);
  /** settles once the screen told the server how its write ended */
  const ended = () => new Promise<void>((go) => settledOutcome.push(go));
  return { core, stage, screen, t, clock, leases, ledger, writers, outcomes, revoke, seq: grant.seq, ended, frames, leaseEnded, browser };
}

describe("the Ovis TUI's writes at the PC's write gate, wired end to end", () => {
  it("a key and a reply that came while it waited reach the core only after the browser's ack, as the screen's, stamped foreign to the browser", async () => {
    const { core, stage, screen, t, leases, ledger, writers, outcomes, revoke, seq, ended } = await wired();
    const before = ledger.mark(t);
    const done = ended();
    expect(screen.type("x")).toEqual([{ sent: true }]);
    await revoke;
    core.program(t).output("\x1b[5n");
    await stage.settle();
    // the ack is withheld: nothing reached the program, and nothing is recorded
    expect([screen.sent(t), ledger.mark(t)]).toEqual([[], before]);
    leases.ack(t, "browser", seq);
    await done;
    await stage.settle();
    expect([screen.sent(t), writers, outcomes]).toEqual([["DATA 78", "AUTOMATIC_INPUT 1b5b306e"], [screenWriter("s1")], ["handed"]]);
    const read = ledger.mark(t);
    expect([read, ledger.stamp(t, before, read, "browser")]).toEqual([before + 2, { through: before + 2, foreign: true }]);
  });

  it("with the ack withheld past the lease's bound, the key goes once the browser's permission has surely run out", async () => {
    const { stage, screen, t, clock, writers, outcomes, revoke, ended } = await wired();
    const done = ended();
    screen.type("x");
    await revoke;
    await stage.settle();
    expect(screen.sent(t)).toEqual([]);
    clock.advance(LEASE_TTL_MS + LEASE_MARGIN_MS);
    await done;
    await stage.settle();
    expect([screen.sent(t), writers, outcomes]).toEqual([["DATA 78"], [screenWriter("s1")], ["handed"]]);
  });

  it("an admission whose answer never came: the keys reach the core once, in order, and the pane is unknown: the browser's guesses end, no renewal, no grant", async () => {
    const { stage, screen, t, clock, leases, frames, leaseEnded, browser, seq } = await wired(true);
    expect(screen.type("ab")).toEqual([{ sent: true }, { sent: true }]);
    await leaseEnded;
    await stage.settle();
    // the frame a browser ends its epoch on, erasing every guess (apps/web/src/lib/useTerminalMount.lease.test.ts)
    expect([screen.sent(t), frames.at(-1)]).toEqual([["DATA 61", "DATA 62"], { type: "lease-end", pane_id: t, seq, reason: "ended" }]);
    leases.request(t, "browser", browser);
    clock.advance(LEASE_TTL_MS + LEASE_MARGIN_MS);
    const other: LeaseServerFrame[] = [];
    leases.request(t, "other", (frame) => other.push(frame));
    expect([frames.at(-1), other]).toEqual([{ type: "lease-end", pane_id: t, reason: "refused" }, [{ type: "lease-end", pane_id: t, reason: "refused" }]]);
  });
});
