import { describe, expect, test } from "bun:test";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import { admitted, handOver, handOverHeld } from "../herdr/channel.ts";
import { InputLedger, ovisWriter, typingOf, type Writer } from "./input-ledger.ts";
import { LEASE_ACK_MS, LEASE_IDLE_MS, type LeaseClock, TypingLeases } from "./typing-lease.ts";

/** A clock the test moves: timers run when it passes their time, in order, also those they set. */
function fakeClock(): { clock: LeaseClock; advance(ms: number): void } {
  let at = 0;
  const due: { at: number; run: () => void; live: boolean }[] = [];
  return {
    clock: { now: () => at, after: (ms, run) => { const timer = { at: at + ms, run, live: true }; due.push(timer); return () => { timer.live = false; }; } },
    advance(ms) {
      const until = at + ms;
      for (;;) {
        const next = due.filter((timer) => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        at = next.at;
        next.live = false;
        next.run();
      }
      at = until;
    },
  };
}

/** Whether `promise` settled once every queued microtask ran: no timer, no sleep. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  return done;
}

function leases() {
  const time = fakeClock();
  const gate = new TypingLeases(time.clock);
  const told = new Map<string, LeaseServerFrame[]>();
  const tell = (connection: string) => (frame: LeaseServerFrame) => { told.set(connection, [...told.get(connection) ?? [], frame]); };
  const hold = (connection: string, pane = "p"): number => {
    gate.request(pane, connection, tell(connection));
    const grant = told.get(connection)?.at(-1);
    if (grant?.type !== "lease-grant") throw new Error(`${connection} was not granted: ${JSON.stringify(grant)}`);
    return grant.seq;
  };
  return { gate, time, told: (connection: string) => told.get(connection) ?? [], tell, hold };
}

const HTTP: Writer = ovisWriter("http");

describe("TypingLeases: one holder per pane", () => {
  test("two connections cannot both hold a pane's lease; another pane's is its own", () => {
    const { gate, told, tell, hold } = leases();
    hold("c");
    gate.request("p", "d", tell("d"));
    expect(told("d")).toEqual([{ type: "lease-end", pane_id: "p", reason: "refused" }]);
    expect(hold("d", "q")).toBeGreaterThan(0);
    expect([gate.opens("p", typingOf("c")), gate.opens("p", typingOf("d"))]).toEqual([true, false]);
  });

  test("the holder's own keys never wait, also while a revoke waits for its ack", async () => {
    const { gate, hold } = leases();
    hold("c");
    expect(gate.enter("p", typingOf("c"))).not.toBeNull();
    expect(await settled(gate.admit("p", typingOf("c")))).toBe(true);
    void gate.admit("p", HTTP);
    expect(gate.enter("p", typingOf("c"))).not.toBeNull();
    expect(await settled(gate.admit("p", typingOf("c")))).toBe(true);
  });

  test("a server write is foreign to the holder too: its own composer send revokes it", async () => {
    const { gate, told, hold } = leases();
    const seq = hold("c");
    expect(gate.enter("p", ovisWriter("composer", "c"))).toBeNull();
    void gate.admit("p", ovisWriter("composer", "c"));
    expect(told("c").at(-1)).toEqual({ type: "lease-revoke", pane_id: "p", seq });
  });
});

describe("TypingLeases: another writer waits for the holder", () => {
  test("ack withheld: the write waits and the gate stays shut; the ack lets it go, once", async () => {
    const { gate, time, told, hold } = leases();
    const seq = hold("c");
    const waiting = gate.admit("p", HTTP);
    expect(told("c").at(-1)).toEqual({ type: "lease-revoke", pane_id: "p", seq });
    time.advance(LEASE_ACK_MS - 1);
    expect(await settled(waiting)).toBe(false);
    expect(gate.enter("p", HTTP)).toBeNull();
    gate.ack("p", "c", seq);
    expect(await settled(waiting)).toBe(true);
    gate.ack("p", "c", seq);
    expect(told("c").filter((frame) => frame.type === "lease-revoke")).toHaveLength(1);
    expect(gate.opens("p", HTTP)).toBe(true);
  });

  test("writers that come while a revoke waits share it: one revoke, all go at the ack", async () => {
    const { gate, told, hold } = leases();
    const seq = hold("c");
    const first = gate.admit("p", HTTP);
    const second = gate.admit("p", typingOf("d"));
    expect(told("c").filter((frame) => frame.type === "lease-revoke")).toHaveLength(1);
    gate.ack("p", "c", seq);
    expect([await settled(first), await settled(second)]).toEqual([true, true]);
  });

  test("an ack naming another grant, or from another connection, lets nothing go", async () => {
    const { gate, hold } = leases();
    const seq = hold("c");
    const waiting = gate.admit("p", HTTP);
    gate.ack("p", "c", seq + 1);
    gate.ack("p", "d", seq);
    expect(await settled(waiting)).toBe(false);
  });

  test("the holder leaving (a disconnect, a detach) lets the write go at once", async () => {
    const { gate, hold } = leases();
    hold("c");
    const waiting = gate.admit("p", HTTP);
    gate.leave("c");
    expect(await settled(waiting)).toBe(true);
  });

  test("the holder giving it back lets the write go", async () => {
    const { gate, hold } = leases();
    const seq = hold("c");
    const waiting = gate.admit("p", HTTP);
    gate.release("p", "c", seq);
    expect(await settled(waiting)).toBe(true);
  });

  test("timeout: the PC drops the lease, tells the holder, and the write goes; a late ack changes nothing", async () => {
    const { gate, time, told, hold } = leases();
    const seq = hold("c");
    const waiting = gate.admit("p", HTTP);
    time.advance(LEASE_ACK_MS);
    expect(await settled(waiting)).toBe(true);
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq, reason: "timeout" });
    gate.ack("p", "c", seq);
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq, reason: "timeout" });
  });
});

describe("TypingLeases: no grant while another writer's bytes may still reach the pane", () => {
  test("a write admitted and not yet handed keeps every other connection from the lease until it leaves", async () => {
    const { gate, told, tell, hold } = leases();
    const pass = await gate.admit("p", HTTP);
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", reason: "refused" });
    pass.leave();
    pass.leave();
    expect(hold("c")).toBeGreaterThan(0);
  });

  test("the holder asking again after a timeout is refused while the write it let through still goes", async () => {
    const { gate, time, told, tell, hold } = leases();
    hold("c");
    const waiting = gate.admit("p", HTTP);
    time.advance(LEASE_ACK_MS);
    const pass = await waiting;
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)).toMatchObject({ type: "lease-end", reason: "refused" });
    pass.leave();
    expect(hold("c")).toBeGreaterThan(0);
  });

  test("a connection's own typing in flight keeps no one but others from its lease", async () => {
    const { gate, tell, told } = leases();
    const pass = await gate.admit("p", typingOf("c"));
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)?.type).toBe("lease-grant");
    pass.leave();
  });
});

describe("TypingLeases: idle and reconnect", () => {
  test("the PC ends a lease whose holder typed nothing for LEASE_IDLE_MS; typing keeps it", () => {
    const { gate, time, told, hold } = leases();
    const seq = hold("c");
    time.advance(LEASE_IDLE_MS - 1);
    gate.enter("p", typingOf("c"))?.leave();
    time.advance(LEASE_IDLE_MS - 1);
    expect(told("c").at(-1)?.type).toBe("lease-grant");
    time.advance(1);
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq, reason: "idle" });
    expect(gate.opens("p", HTTP)).toBe(true);
  });

  test("a reconnect is a new connection: the old lease ended at the disconnect, and its frames name nothing now", () => {
    const { gate, told, hold } = leases();
    const old = hold("c");
    gate.leave("c");
    const fresh = hold("c2");
    expect(fresh).not.toBe(old);
    gate.ack("p", "c", old);
    gate.release("p", "c", old);
    expect(gate.opens("p", HTTP)).toBe(false);
    expect(told("c2")).toEqual([{ type: "lease-grant", pane_id: "p", seq: fresh }]);
  });

  test("leaving one pane ends that lease alone, told as ended", () => {
    const { gate, told, hold } = leases();
    const p = hold("c", "p");
    hold("c", "q");
    gate.leave("c", "p");
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq: p, reason: "ended" });
    expect(gate.opens("q", HTTP)).toBe(false);
  });
});

describe("the ledger's hand-off goes through the gate", () => {
  test("a synchronous sink writes nothing while another connection holds the lease, and records nothing", () => {
    const { gate, hold } = leases();
    const ledger = new InputLedger(gate);
    hold("c");
    const bytes: string[] = [];
    expect(handOver(ledger.handOff("p", typingOf("d")), () => { bytes.push("x"); return true; })).toBe(false);
    expect([bytes, ledger.mark("p")]).toEqual([[], 0]);
    expect(handOver(ledger.handOff("p", typingOf("c")), () => { bytes.push("own"); return true; })).toBe(true);
    expect([bytes, ledger.mark("p")]).toEqual([["own"], 1]);
  });

  test("no foreign byte reaches the sink before the ack; after it, it lands once and is recorded", async () => {
    const { gate, hold } = leases();
    const ledger = new InputLedger(gate);
    const seq = hold("c");
    const bytes: string[] = [];
    const hand = ledger.handOff("p", typingOf("d"));
    const writing = admitted(hand, async () => handOver(hand, () => { bytes.push("x"); return true; }));
    expect(await settled(writing)).toBe(false);
    expect(bytes).toEqual([]);
    gate.ack("p", "c", seq);
    expect(await writing).toBe(true);
    expect([bytes, ledger.mark("p")]).toEqual([["x"], 1]);
  });

  test("a held write is not begun before the ack", async () => {
    const { gate, hold } = leases();
    const ledger = new InputLedger(gate);
    const seq = hold("c");
    const sent: string[] = [];
    const held = handOverHeld(ledger.handOff("p", ovisWriter("card")), async () => { sent.push("Escape"); });
    expect(await settled(held)).toBe(false);
    expect([sent, ledger.mark("p")]).toEqual([[], 0]);
    gate.ack("p", "c", seq);
    await held;
    expect([sent, ledger.mark("p")]).toEqual([["Escape"], 2]);
  });

  test("a write refused at its sink after admission leaves the gate: the lease can be granted again", async () => {
    const { gate, hold } = leases();
    const ledger = new InputLedger(gate);
    const hand = ledger.handOff("p", HTTP);
    await expect(admitted(hand, async () => { throw new Error("hc refused"); })).rejects.toThrow("hc refused");
    expect(hold("c")).toBeGreaterThan(0);
  });
});
