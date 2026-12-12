import { describe, expect, test } from "bun:test";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import { admitted, handOver, handOverHeld } from "../herdr/channel.ts";
import { InputLedger, ovisWriter, typingOf, type Writer } from "./input-ledger.ts";
import { LEASE_MARGIN_MS, LEASE_TTL_MS, type LeaseClock, TypingLeases } from "./typing-lease.ts";

/** A clock the test moves: timers run when it passes their time, in order, also those they set. */
function fakeClock(): { clock: LeaseClock; advance(ms: number): void; now(): number } {
  let at = 0;
  const due: { at: number; run: () => void; live: boolean }[] = [];
  return {
    now: () => at,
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

/** Whether `promise` has settled, read off the promise itself: the gate settles its own at once, in ack, leave or the clock. */
const settled = (promise: Promise<unknown>): boolean => Bun.peek.status(promise) !== "pending";

/** The promises `gate.admit` hands out, in order: a sink behind one can run only once it settled. */
function admits(gate: TypingLeases): Promise<unknown>[] {
  const made: Promise<unknown>[] = [];
  const admit = gate.admit.bind(gate);
  gate.admit = (paneId, writer) => { const promise = admit(paneId, writer); made.push(promise); return promise; };
  return made;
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
/** Past it the client's permission from a grant or renewal at time 0 has surely run out. */
const SURELY_OVER = LEASE_TTL_MS + LEASE_MARGIN_MS;

describe("TypingLeases: one holder per pane", () => {
  test("two connections cannot both hold a pane's lease; another pane's is its own; a grant names its TTL", () => {
    const { gate, told, tell, hold } = leases();
    hold("c");
    expect(told("c")[0]).toEqual({ type: "lease-grant", pane_id: "p", seq: 1, ttl_ms: LEASE_TTL_MS });
    gate.request("p", "d", tell("d"));
    expect(told("d")).toEqual([{ type: "lease-end", pane_id: "p", reason: "refused" }]);
    expect(hold("d", "q")).toBeGreaterThan(0);
    expect([gate.opens("p", typingOf("c")), gate.opens("p", typingOf("d"))]).toEqual([true, false]);
  });

  test("the holder's own keys never wait, also while a revoke waits for its ack", async () => {
    const { gate, hold } = leases();
    hold("c");
    expect(gate.enter("p", typingOf("c"))).not.toBeNull();
    expect(settled(gate.admit("p", typingOf("c")))).toBe(true);
    void gate.admit("p", HTTP);
    expect(gate.enter("p", typingOf("c"))).not.toBeNull();
    expect(settled(gate.admit("p", typingOf("c")))).toBe(true);
  });

  test("a server write is foreign to the holder too: its own composer send revokes it", () => {
    const { gate, told, hold } = leases();
    const seq = hold("c");
    expect(gate.enter("p", ovisWriter("composer", "c"))).toBeNull();
    void gate.admit("p", ovisWriter("composer", "c"));
    expect(told("c").at(-1)).toEqual({ type: "lease-revoke", pane_id: "p", seq });
  });

  test("own typing is admitted at once but held: no other connection is granted until its bytes were handed (#1)", () => {
    const { gate, told, tell, hold } = leases();
    const seq = hold("c");
    const own = gate.enter("p", typingOf("c"))!;
    gate.release("p", "c", seq);
    gate.request("p", "d", tell("d"));
    expect(told("d").at(-1)).toEqual({ type: "lease-end", pane_id: "p", reason: "refused" });
    own.leave();
    expect(hold("d")).toBeGreaterThan(seq);
  });
});

describe("TypingLeases: another writer waits for the holder", () => {
  test("ack withheld: the write waits and the gate stays shut; the ack lets it go, once", async () => {
    const { gate, told, hold } = leases();
    const seq = hold("c");
    const waiting = gate.admit("p", HTTP);
    expect(told("c").at(-1)).toEqual({ type: "lease-revoke", pane_id: "p", seq });
    expect(settled(waiting)).toBe(false);
    expect(gate.enter("p", HTTP)).toBeNull();
    gate.ack("p", "c", seq);
    expect(settled(waiting)).toBe(true);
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
    expect([settled(first), settled(second)]).toEqual([true, true]);
  });

  test("an ack naming another grant, or from another connection, lets nothing go", async () => {
    const { gate, hold } = leases();
    const seq = hold("c");
    const waiting = gate.admit("p", HTTP);
    gate.ack("p", "c", seq + 1);
    gate.ack("p", "d", seq);
    expect(settled(waiting)).toBe(false);
  });

  test("the holder leaving (a disconnect, a detach) or giving it back lets the write go at once", async () => {
    const left = leases();
    left.hold("c");
    const afterLeave = left.gate.admit("p", HTTP);
    left.gate.leave("c");
    expect(settled(afterLeave)).toBe(true);
    const released = leases();
    const seq = released.hold("c");
    const afterRelease = released.gate.admit("p", HTTP);
    released.gate.release("p", "c", seq);
    expect(settled(afterRelease)).toBe(true);
  });

  test("a revoke whose sending drops the holder at once (its socket closes) still lets the write go, and a fresh grant follows (#2)", async () => {
    const { gate, hold, tell, told } = leases();
    gate.request("p", "c", (frame) => { if (frame.type === "lease-revoke") gate.leave("c"); });
    const pass = await gate.admit("p", HTTP);
    expect(gate.opens("p", HTTP)).toBe(true);
    pass.leave();
    gate.request("p", "d", tell("d"));
    expect(told("d").at(-1)?.type).toBe("lease-grant");
    expect(hold("e", "q")).toBeGreaterThan(0);
  });
});

describe("TypingLeases: the TTL bounds every wait (#5)", () => {
  test("ack missing: the write goes only once the client's permission has surely run out, never at the revoke's own deadline", async () => {
    const { gate, time, told, hold } = leases();
    const seq = hold("c");
    time.advance(LEASE_TTL_MS - 100);
    const waiting = gate.admit("p", HTTP);
    time.advance(SURELY_OVER - time.now() - 1);
    expect(settled(waiting)).toBe(false);
    time.advance(1);
    expect(settled(waiting)).toBe(true);
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq, reason: "timeout" });
    gate.ack("p", "c", seq);
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq, reason: "timeout" });
  });

  test("a renewal moves the bound to its own time; a renewal asked while a revoke waits moves nothing", async () => {
    const { gate, time, tell, told, hold } = leases();
    hold("c");
    time.advance(1_000);
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)).toMatchObject({ type: "lease-grant", ttl_ms: LEASE_TTL_MS });
    const waiting = gate.admit("p", HTTP);
    time.advance(200);
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)).toMatchObject({ type: "lease-end", reason: "refused" });
    time.advance(1_000 + SURELY_OVER - time.now() - 1);
    expect(settled(waiting)).toBe(false);
    time.advance(1);
    expect(settled(waiting)).toBe(true);
  });

  test("a lease nobody renews ends once its TTL has surely run out, renewed it stays", () => {
    const { gate, time, told, tell, hold } = leases();
    const seq = hold("c");
    time.advance(SURELY_OVER - 1);
    gate.request("p", "c", tell("c"));
    time.advance(SURELY_OVER - 1);
    expect(told("c").at(-1)?.type).toBe("lease-grant");
    time.advance(1);
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq, reason: "expired" });
    expect(gate.opens("p", HTTP)).toBe(true);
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

  test("a connection's own typing in flight keeps no one but others from its lease", async () => {
    const { gate, tell, told } = leases();
    const pass = await gate.admit("p", typingOf("c"));
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)?.type).toBe("lease-grant");
    pass.leave();
  });

  test("a write whose outcome is unknown keeps the pane from every grant, input still flowing, until its attach is fresh (#3)", async () => {
    const { gate, told, tell, hold } = leases();
    const pass = await gate.admit("p", HTTP);
    pass.unsure();
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", reason: "refused" });
    const next = gate.enter("p", typingOf("d"));
    expect(next).not.toBeNull();
    next!.leave();
    gate.request("p", "d", tell("d"));
    expect(told("d").at(-1)?.type).toBe("lease-end");
    gate.fresh("p");
    expect(hold("c")).toBeGreaterThan(0);
  });
});

describe("TypingLeases: lifecycle", () => {
  test("a reconnect is a new connection: the old lease ended at the disconnect, and its frames name nothing now", () => {
    const { gate, told, hold } = leases();
    const old = hold("c");
    gate.leave("c");
    const fresh = hold("c2");
    expect(fresh).not.toBe(old);
    gate.ack("p", "c", old);
    gate.release("p", "c", old);
    expect(gate.opens("p", HTTP)).toBe(false);
    expect(told("c2")).toEqual([{ type: "lease-grant", pane_id: "p", seq: fresh, ttl_ms: LEASE_TTL_MS }]);
  });

  test("leaving one pane ends that lease alone, told as ended; a pane losing its ready attach ends its lease", () => {
    const { gate, told, hold } = leases();
    const p = hold("c", "p");
    const q = hold("c", "q");
    gate.leave("c", "p");
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "p", seq: p, reason: "ended" });
    expect(gate.opens("q", HTTP)).toBe(false);
    gate.endPane("q");
    expect(told("c").at(-1)).toEqual({ type: "lease-end", pane_id: "q", seq: q, reason: "ended" });
    expect(gate.opens("q", HTTP)).toBe(true);
  });

  test("tells whether the holder is being asked to give its lease back", () => {
    const { gate, hold } = leases();
    hold("c");
    expect(gate.revoking("p", "c")).toBe(false);
    void gate.admit("p", HTTP);
    expect([gate.revoking("p", "c"), gate.revoking("p", "d")]).toEqual([true, false]);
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
    const asked = admits(gate);
    const bytes: string[] = [];
    const hand = ledger.handOff("p", typingOf("d"));
    const writing = admitted(hand, async () => handOver(hand, () => { bytes.push("x"); return true; }));
    expect(asked.map(settled)).toEqual([false]);
    expect(bytes).toEqual([]);
    gate.ack("p", "c", seq);
    expect(asked.map(settled)).toEqual([true]);
    expect(await writing).toBe(true);
    expect([bytes, ledger.mark("p")]).toEqual([["x"], 1]);
  });

  test("a held write is not begun before the ack", async () => {
    const { gate, hold } = leases();
    const ledger = new InputLedger(gate);
    const seq = hold("c");
    const asked = admits(gate);
    const sent: string[] = [];
    const held = handOverHeld(ledger.handOff("p", ovisWriter("card")), async () => { sent.push("Escape"); });
    expect(asked.map(settled)).toEqual([false]);
    expect([sent, ledger.mark("p")]).toEqual([[], 0]);
    gate.ack("p", "c", seq);
    expect(asked.map(settled)).toEqual([true]);
    await held;
    expect([sent, ledger.mark("p")]).toEqual([["Escape"], 2]);
  });

  test("a held write that failed with an unknown outcome leaves the pane uncertain; one its owner refused does not (#3)", async () => {
    const { gate, tell, told } = leases();
    const ledger = new InputLedger(gate);
    const lost = new Error("the line ended");
    const unknown = (error: unknown) => error === lost;
    await expect(handOverHeld(ledger.handOff("p", HTTP), async () => { throw new Error("refused by its owner"); }, unknown)).rejects.toThrow("refused");
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)?.type).toBe("lease-grant");
    gate.leave("c");
    await expect(handOverHeld(ledger.handOff("p", HTTP), async () => { throw lost; }, unknown)).rejects.toBe(lost);
    gate.request("p", "c", tell("c"));
    expect(told("c").at(-1)).toMatchObject({ type: "lease-end", reason: "refused" });
  });

  test("a write refused at its sink after admission leaves the gate: the lease can be granted again", async () => {
    const { gate, hold } = leases();
    const ledger = new InputLedger(gate);
    const hand = ledger.handOff("p", HTTP);
    await expect(admitted(hand, async () => { throw new Error("hc refused"); })).rejects.toThrow("hc refused");
    expect(hold("c")).toBeGreaterThan(0);
  });
});
