import type { LeaseEndReason, LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import type { Writer } from "./input-ledger.ts";

/**
 * A grant's or renewal's life. Its client counts it from when it sent the request, before the PC granted, so the
 * client's permission always runs out before the PC's count of it does.
 */
export const LEASE_TTL_MS = 1_500;
/** Slack for the two clocks' rates: past grant time + TTL + this, the client's permission has surely run out. */
export const LEASE_MARGIN_MS = 250;

/** Whether `writer` is `connection`'s own typing: the one writer a holder's lease never holds back. */
export const ownWrite = (writer: Writer, connection: string): boolean => writer.kind === "typing" && writer.connection === connection;

export interface LeaseClock { now(): number; after(ms: number, run: () => void): () => void }

const realClock: LeaseClock = {
  now: () => performance.now(),
  after: (ms, run) => { const timer = setTimeout(run, ms); timer.unref?.(); return () => clearTimeout(timer); },
};

/**
 * A write's place at the gate, from admission until its bytes were handed or never will be (`leave`), or until its
 * outcome turned unknown (`unsure`: its owner may still type it). Leaving twice is once.
 */
export interface Pass { leave(): void; unsure(): void }

type Tell = (frame: LeaseServerFrame) => void;

interface Holder {
  connection: string;
  seq: number;
  tell: Tell;
  stopExpiry: () => void;
  /** a revoke sent, waiting for the ack: the writers held behind it */
  revoke: { waiters: (() => void)[] } | null;
}

interface Gate {
  holder: Holder | null;
  passes: Set<{ writer: Writer }>;
  /** a write here ended with an unknown outcome: no grant until a fresh attach of the pane (`fresh`) */
  unsure: boolean;
}

/**
 * The typing lease of every pane this PC owns the attach of, and the write gate it guards (docs/terminal-input.md). One
 * holder per pane. While a lease is held, every other writer's bytes wait at `admit` (or are refused at `enter`) until
 * the holder acks a revoke, leaves, gives it back, or its permission has surely run out (its last grant or renewal +
 * LEASE_TTL_MS + LEASE_MARGIN_MS; then the PC ends the lease itself). No lease is granted while another writer's bytes
 * are admitted and not yet handed (a Pass not left, the holder's own included), nor on a pane where a write's outcome
 * is unknown, so once granted no other Ovis writer's byte reaches the pane before its holder was told and its
 * permission was given up or ran out. The holder's own typing never waits.
 */
export class TypingLeases {
  private readonly gates = new Map<string, Gate>();
  private seq = 0;

  constructor(private readonly clock: LeaseClock = realClock) {}

  private gate(paneId: string): Gate {
    let gate = this.gates.get(paneId);
    if (gate === undefined) this.gates.set(paneId, gate = { holder: null, passes: new Set(), unsure: false });
    return gate;
  }

  private tidy(paneId: string, gate: Gate): void {
    if (gate.holder === null && gate.passes.size === 0 && !gate.unsure && this.gates.get(paneId) === gate) this.gates.delete(paneId);
  }

  /**
   * Grants `connection` the pane's lease, or renews the one it holds (a fresh TTL from now), or tells it why not: another
   * holds it, a revoke of its own waits for its ack, another writer's bytes are admitted, or a write's outcome is unknown.
   */
  request(paneId: string, connection: string, tell: Tell): void {
    const gate = this.gate(paneId);
    const held = gate.holder;
    if (held?.connection === connection && held.revoke === null) {
      this.expireAfterTtl(paneId, held);
      tell({ type: "lease-grant", pane_id: paneId, seq: held.seq, ttl_ms: LEASE_TTL_MS });
      return;
    }
    if (held !== null || gate.unsure || [...gate.passes].some((pass) => !ownWrite(pass.writer, connection))) {
      tell({ type: "lease-end", pane_id: paneId, reason: "refused" });
      this.tidy(paneId, gate);
      return;
    }
    const holder: Holder = { connection, seq: ++this.seq, tell, stopExpiry: () => {}, revoke: null };
    gate.holder = holder;
    this.expireAfterTtl(paneId, holder);
    tell({ type: "lease-grant", pane_id: paneId, seq: holder.seq, ttl_ms: LEASE_TTL_MS });
  }

  /** The lease ends once the permission of its latest grant or renewal has surely run out: `timeout` if a writer waits. */
  private expireAfterTtl(paneId: string, holder: Holder): void {
    holder.stopExpiry();
    holder.stopExpiry = this.clock.after(LEASE_TTL_MS + LEASE_MARGIN_MS, () => {
      if (this.gates.get(paneId)?.holder === holder) this.end(paneId, holder.revoke === null ? "expired" : "timeout");
    });
  }

  /** Ends the pane's lease, telling its holder why (null: it gave it back or acked), and lets every waiting writer go. */
  private end(paneId: string, reason: LeaseEndReason | null): void {
    const gate = this.gates.get(paneId);
    const holder = gate?.holder;
    if (gate === undefined || holder == null) return;
    gate.holder = null;
    holder.stopExpiry();
    // the writers go before the holder is told: a tell can close its socket, and that close comes back here
    for (const go of holder.revoke?.waiters.splice(0) ?? []) go();
    if (reason !== null) holder.tell({ type: "lease-end", pane_id: paneId, seq: holder.seq, reason });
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

  /** `connection` left the pane (`paneId`) or every pane (a disconnect, observe mode, a suspended relay): its leases there end. */
  leave(connection: string, paneId?: string): void {
    for (const [pane, gate] of [...this.gates]) {
      if ((paneId === undefined || pane === paneId) && gate.holder?.connection === connection) this.end(pane, "ended");
    }
  }

  /** The pane's attach stopped taking input (restarting, held by another bridge, a fit being opened): its lease ends. */
  endPane(paneId: string): void {
    this.end(paneId, "ended");
  }

  /** A fresh attach of the pane is ready: what an earlier write of unknown outcome might still do no longer counts. */
  fresh(paneId: string): void {
    const gate = this.gates.get(paneId);
    if (gate === undefined) return;
    gate.unsure = false;
    this.tidy(paneId, gate);
  }

  /** Whether `connection` holds the pane's lease and is being asked to give it back. */
  revoking(paneId: string, connection: string): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return holder?.connection === connection && holder.revoke !== null;
  }

  /** Whether `writer`'s bytes may reach the pane without waiting: no lease, or its holder's own typing. */
  opens(paneId: string, writer: Writer): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return holder == null || ownWrite(writer, holder.connection);
  }

  /** Admits `writer` now, or null while another connection holds the pane's lease (wait with `admit`). */
  enter(paneId: string, writer: Writer): Pass | null {
    return this.opens(paneId, writer) ? this.pass(paneId, writer) : null;
  }

  /**
   * Admits `writer`, first revoking another connection's lease: once its holder acks, leaves, gives it back, or its
   * permission has surely run out (then the PC ends the lease, telling the holder `timeout`). Never longer, never refused.
   */
  admit(paneId: string, writer: Writer): Promise<Pass> {
    // held from now, the holder's own included: no one else is granted the lease while these bytes wait or go
    const pass = this.pass(paneId, writer);
    const holder = this.gates.get(paneId)?.holder;
    if (holder == null || ownWrite(writer, holder.connection)) return Promise.resolve(pass);
    const { promise, resolve } = Promise.withResolvers<Pass>();
    const first = holder.revoke === null;
    // the waiter first: telling the holder can drop it at once (its socket closes), and that must let this write go
    (holder.revoke ??= { waiters: [] }).waiters.push(() => resolve(pass));
    if (first) holder.tell({ type: "lease-revoke", pane_id: paneId, seq: holder.seq });
    return promise;
  }

  private pass(paneId: string, writer: Writer): Pass {
    const gate = this.gate(paneId);
    const entry = { writer };
    gate.passes.add(entry);
    const leave = (): boolean => {
      if (!gate.passes.delete(entry)) return false;
      this.tidy(paneId, gate);
      return true;
    };
    return {
      leave: () => { leave(); },
      unsure: () => { if (gate.passes.has(entry)) { gate.unsure = true; leave(); } },
    };
  }
}

export const typingLeases = new TypingLeases();
