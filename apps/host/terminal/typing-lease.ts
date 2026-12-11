import type { LeaseEndReason, LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import type { Writer } from "./input-ledger.ts";

/** How long another writer waits for the holder's ack: past it the PC ends the lease and the bytes go. */
export const LEASE_ACK_MS = 2_000;
/** A lease whose holder typed nothing for this long ends (its client gives it back sooner). */
export const LEASE_IDLE_MS = 30_000;

/** Whether `writer` is `connection`'s own typing: the one writer a holder's lease never holds back. */
export const ownWrite = (writer: Writer, connection: string): boolean => writer.kind === "typing" && writer.connection === connection;

export interface LeaseClock { now(): number; after(ms: number, run: () => void): () => void }

const realClock: LeaseClock = {
  now: () => performance.now(),
  after: (ms, run) => { const timer = setTimeout(run, ms); timer.unref?.(); return () => clearTimeout(timer); },
};

/** A write's place at the gate, from admission until its bytes were handed or never will be. Leaving twice is once. */
export interface Pass { leave(): void }

const HOLDER_PASS: Pass = { leave() {} };

type Tell = (frame: LeaseServerFrame) => void;

interface Holder {
  connection: string;
  seq: number;
  tell: Tell;
  /** when it last typed or asked */
  active: number;
  stopIdle: () => void;
  /** a revoke sent, waiting for the ack: the writers held behind it */
  revoke: { stop: () => void; waiters: (() => void)[] } | null;
}

interface Gate { holder: Holder | null; passes: Set<{ writer: Writer }> }

/**
 * The typing lease of every pane this PC owns the attach of, and the write gate it guards (docs/terminal-input.md). One
 * holder per pane. While a lease is held, every other writer's bytes wait at `admit` (or are refused at `enter`) until
 * the holder acks a revoke, leaves, gives it back, or LEASE_ACK_MS passes and the PC ends the lease itself. A lease is
 * never granted while another writer's bytes are admitted and not yet handed (a Pass not left), so once granted no
 * other Ovis writer's byte reaches the pane before its holder was told. The holder's own typing never waits.
 */
export class TypingLeases {
  private readonly gates = new Map<string, Gate>();
  private seq = 0;

  constructor(private readonly clock: LeaseClock = realClock) {}

  private gate(paneId: string): Gate {
    let gate = this.gates.get(paneId);
    if (gate === undefined) this.gates.set(paneId, gate = { holder: null, passes: new Set() });
    return gate;
  }

  private tidy(paneId: string, gate: Gate): void {
    if (gate.holder === null && gate.passes.size === 0 && this.gates.get(paneId) === gate) this.gates.delete(paneId);
  }

  /** Grants `connection` the pane's lease, or tells it why not. Asked again by the holder, it stands as it was. */
  request(paneId: string, connection: string, tell: Tell): void {
    const gate = this.gate(paneId);
    const held = gate.holder;
    if (held?.connection === connection && held.revoke === null) {
      held.active = this.clock.now();
      tell({ type: "lease-grant", pane_id: paneId, seq: held.seq });
      return;
    }
    if (held !== null || [...gate.passes].some((pass) => !ownWrite(pass.writer, connection))) {
      tell({ type: "lease-end", pane_id: paneId, reason: "refused" });
      this.tidy(paneId, gate);
      return;
    }
    const holder: Holder = { connection, seq: ++this.seq, tell, active: this.clock.now(), stopIdle: () => {}, revoke: null };
    gate.holder = holder;
    this.watchIdle(paneId, holder);
    tell({ type: "lease-grant", pane_id: paneId, seq: holder.seq });
  }

  private watchIdle(paneId: string, holder: Holder): void {
    holder.stopIdle = this.clock.after(LEASE_IDLE_MS - (this.clock.now() - holder.active), () => {
      if (this.gates.get(paneId)?.holder !== holder) return;
      if (this.clock.now() - holder.active >= LEASE_IDLE_MS) this.end(paneId, "idle");
      else this.watchIdle(paneId, holder);
    });
  }

  /** Ends the pane's lease, telling its holder why (null: it gave it back or acked), and lets every waiting writer go. */
  private end(paneId: string, reason: LeaseEndReason | null): void {
    const gate = this.gates.get(paneId);
    const holder = gate?.holder;
    if (gate === undefined || holder == null) return;
    gate.holder = null;
    holder.stopIdle();
    holder.revoke?.stop();
    if (reason !== null) holder.tell({ type: "lease-end", pane_id: paneId, seq: holder.seq, reason });
    for (const go of holder.revoke?.waiters ?? []) go();
    this.tidy(paneId, gate);
  }

  private holds(paneId: string, connection: string, seq: number): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return holder?.connection === connection && holder.seq === seq;
  }

  release(paneId: string, connection: string, seq: number): void {
    if (this.holds(paneId, connection, seq)) this.end(paneId, null);
  }

  /** The holder answers the revoke of grant `seq`: it stopped drawing guesses. */
  ack(paneId: string, connection: string, seq: number): void {
    if (this.holds(paneId, connection, seq) && this.gates.get(paneId)?.holder?.revoke != null) this.end(paneId, null);
  }

  /** `connection` left the pane (`paneId`) or every pane (a disconnect, observe mode): its leases there end at once. */
  leave(connection: string, paneId?: string): void {
    for (const [pane, gate] of [...this.gates]) {
      if ((paneId === undefined || pane === paneId) && gate.holder?.connection === connection) this.end(pane, "ended");
    }
  }

  /** Whether `writer`'s bytes may reach the pane without waiting: no lease, or its holder's own typing. */
  opens(paneId: string, writer: Writer): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return holder == null || ownWrite(writer, holder.connection);
  }

  /** Admits `writer` now, or null while another connection holds the pane's lease (wait with `admit`). */
  enter(paneId: string, writer: Writer): Pass | null {
    const holder = this.gates.get(paneId)?.holder;
    if (holder != null) {
      if (!ownWrite(writer, holder.connection)) return null;
      holder.active = this.clock.now();
      return HOLDER_PASS;
    }
    return this.pass(paneId, writer);
  }

  /**
   * Admits `writer`, first revoking another connection's lease: once its holder acks, leaves, gives it back, or
   * LEASE_ACK_MS passes (then the PC ends the lease, telling the holder `timeout`). Never waits longer, never refuses.
   */
  admit(paneId: string, writer: Writer): Promise<Pass> {
    const holder = this.gates.get(paneId)?.holder;
    if (holder != null && ownWrite(writer, holder.connection)) {
      holder.active = this.clock.now();
      return Promise.resolve(HOLDER_PASS);
    }
    // held from now: no one is granted the lease while these bytes wait or go
    const pass = this.pass(paneId, writer);
    if (holder == null) return Promise.resolve(pass);
    if (holder.revoke === null) {
      holder.revoke = { stop: this.clock.after(LEASE_ACK_MS, () => { if (this.gates.get(paneId)?.holder === holder) this.end(paneId, "timeout"); }), waiters: [] };
      holder.tell({ type: "lease-revoke", pane_id: paneId, seq: holder.seq });
    }
    const { promise, resolve } = Promise.withResolvers<Pass>();
    holder.revoke.waiters.push(() => resolve(pass));
    return promise;
  }

  private pass(paneId: string, writer: Writer): Pass {
    const gate = this.gate(paneId);
    const entry = { writer };
    gate.passes.add(entry);
    return { leave: () => { if (gate.passes.delete(entry)) this.tidy(paneId, gate); } };
  }
}

export const typingLeases = new TypingLeases();
