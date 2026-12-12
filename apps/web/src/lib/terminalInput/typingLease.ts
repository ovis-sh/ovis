/**
 * This page's side of a pane's typing lease (packages/protocol/typing-lease.ts, docs/terminal-input.md): the permission
 * to draw typing ahead of its echo (predict.ts). While the page holds it, the PC holds every other Ovis writer's bytes
 * at its write gate until the page acks a revoke, gives the lease back, or its permission has surely run out.
 *
 * The first key a line editor's guesses could start with asks for it; keys renew it once half its time went, one
 * request at a time, each with an id its answer must name: a grant answering anything else (a request forgotten since,
 * another id, none) grants nothing and goes back. A grant lasts its `ttl_ms` from this page's send of the request it
 * answers, on the page's elapsed clock, checked each time a guess would be drawn: so the page's permission always ends
 * before the PC's count of it. A pause in typing gives it back.
 *
 * Whatever ends the permission erases the guesses first: a revoke is acked, and a lease this page ends is given back,
 * only once the frame without them is drawn (`lost`). The page put away (hidden, frozen, hidden away), the elapsed and
 * wall clocks parting (the elapsed one may stand still while the page sleeps), the connection lost or replaced and
 * another pane shown all end it at once: no grant is assumed to survive them.
 */
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";
import { pageTimers, type ReadTimers } from "../secretScreen.ts";

/** the elapsed clock (`now`) the permission is counted on, and the wall clock it is checked against */
export interface LeaseTimers extends ReadTimers { wall(): number }
export const pageLeaseTimers: LeaseTimers = { ...pageTimers, wall: () => Date.now() };

/** where a page says it is put away: the document's visibilitychange and freeze, the window's pagehide */
export interface LeasePage {
  readonly document: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  readonly window: EventTarget;
}

export interface LeasePorts {
  /** the pane shown, whose guesses the lease permits */
  pane(): string | null;
  /** sends a frame to the PC now; false when it cannot (no open connection, a PC that grants no lease) */
  send(frame: LeaseClientFrame): boolean;
  /** the permission is gone: erase every guess, then run `then` once the frame without them is drawn */
  lost(then?: () => void): void;
}

/** how far the elapsed and wall clocks may part between a send and a use before the elapsed one is not trusted */
const CLOCK_SLIP_MS = 100;
/** the lease goes back once no key came for this long */
export const LEASE_IDLE_MS = 1_000;

interface Sent { readonly id: number; readonly pane: string; readonly at: number; readonly wall: number }
interface Grant { readonly seq: number; readonly from: Sent; readonly until: number }

export class TypingLease {
  private nextId = 0;
  private asked: Sent | null = null;
  private grant: Grant | null = null;
  private expiry: unknown = null;
  private idle: unknown = null;
  private readonly unlisten: () => void;

  constructor(private readonly ports: LeasePorts, private readonly timers: LeaseTimers, page: LeasePage) {
    const hidden = (): void => { if (page.document.visibilityState === "hidden") this.drop(); };
    const away = (): void => this.drop();
    page.document.addEventListener("visibilitychange", hidden);
    page.document.addEventListener("freeze", away);
    page.window.addEventListener("pagehide", away);
    this.unlisten = () => {
      page.document.removeEventListener("visibilitychange", hidden);
      page.document.removeEventListener("freeze", away);
      page.window.removeEventListener("pagehide", away);
    };
  }

  /** a guess of the pane shown may be drawn now: its grant's time has not run out, on clocks that still agree */
  held(): boolean {
    const grant = this.grant;
    if (grant === null) return false;
    if (grant.from.pane === this.ports.pane() && this.timers.now() < grant.until && !this.slipped(grant.from)) return true;
    this.giveBack();
    return false;
  }

  /** a key the line editor's guesses start or go on with: asks for the lease, or renews it once half its time went */
  typing(): void {
    const pane = this.ports.pane();
    if (pane === null) return;
    if (this.grant !== null && this.grant.from.pane !== pane) this.giveBack();
    if (this.idle !== null) this.timers.clearTimeout(this.idle);
    this.idle = this.timers.setTimeout(() => { this.idle = null; this.giveBack(); }, LEASE_IDLE_MS);
    if (this.asked !== null) return;
    const now = this.timers.now();
    const grant = this.grant;
    if (grant !== null && now < (grant.from.at + grant.until) / 2) return;
    const sent: Sent = { id: ++this.nextId, pane, at: now, wall: this.timers.wall() };
    if (this.ports.send({ type: "lease-request", pane_id: pane, id: sent.id })) this.asked = sent;
  }

  receive(frame: LeaseServerFrame): void {
    switch (frame.type) {
      case "lease-grant": this.granted(frame); return;
      case "lease-revoke": {
        const ack = (): void => { this.ports.send({ type: "lease-ack", pane_id: frame.pane_id, seq: frame.seq }); };
        // nothing of another pane is drawn here: its ack goes at once
        if (frame.pane_id !== this.ports.pane()) { ack(); return; }
        if (this.grant?.from.pane === frame.pane_id && this.grant.seq === frame.seq) this.forget();
        this.ports.lost(ack);
        return;
      }
      case "lease-end": {
        const answers = frame.id !== undefined && frame.id === this.asked?.id && frame.pane_id === this.asked.pane;
        if (answers) this.asked = null;
        const grant = this.grant;
        if (grant === null || grant.from.pane !== frame.pane_id || !(answers || frame.seq === grant.seq)) return;
        this.forget();
        this.ports.lost();
        return;
      }
    }
  }

  /** the connection lost or replaced, the page put away: the permission ends now, and the open request is forgotten */
  drop(): void {
    this.asked = null;
    this.giveBack();
  }

  /** the terminal goes and draws nothing more: the lease goes back at once */
  dispose(): void {
    this.unlisten();
    if (this.idle !== null) this.timers.clearTimeout(this.idle);
    this.idle = null;
    this.asked = null;
    const grant = this.grant;
    this.forget();
    if (grant !== null) this.ports.send({ type: "lease-release", pane_id: grant.from.pane, seq: grant.seq });
  }

  private granted(frame: Extract<LeaseServerFrame, { type: "lease-grant" }>): void {
    const sent = this.asked;
    const current = this.grant !== null && this.grant.from.pane === frame.pane_id && this.grant.seq === frame.seq;
    // only the answer to the request still open: anything else grants nothing, and a grant not held goes back
    if (sent === null || frame.id !== sent.id || frame.pane_id !== sent.pane || this.slipped(sent)) {
      if (sent !== null && frame.id === sent.id) this.asked = null;
      if (!current) this.ports.send({ type: "lease-release", pane_id: frame.pane_id, seq: frame.seq });
      return;
    }
    this.asked = null;
    this.disarm();
    const grant: Grant = { seq: frame.seq, from: sent, until: sent.at + frame.ttl_ms };
    this.grant = grant;
    this.expiry = this.timers.setTimeout(() => { this.expiry = null; if (this.grant === grant) this.giveBack(); }, Math.max(0, grant.until - this.timers.now()));
  }

  /** this page ends its permission: the guesses go first, then the lease goes back to the PC */
  private giveBack(): void {
    const grant = this.grant;
    this.forget();
    if (grant === null) return;
    this.ports.lost(() => { this.ports.send({ type: "lease-release", pane_id: grant.from.pane, seq: grant.seq }); });
  }

  private forget(): void {
    this.grant = null;
    this.disarm();
  }

  private disarm(): void {
    if (this.expiry !== null) this.timers.clearTimeout(this.expiry);
    this.expiry = null;
  }

  private slipped(from: Sent): boolean {
    return Math.abs((this.timers.now() - from.at) - (this.timers.wall() - from.wall)) > CLOCK_SLIP_MS;
  }
}
