import { describe, expect, test } from "bun:test";
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";
import { fakePage, manualClock } from "./predict.test-support.ts";
import { SessionLeases, type TypingLease } from "./typingLease.ts";

const PANE = "p1";

/**
 * A connection's leases with one terminal drawing the pane it shows, its frames to the PC and its permission losses
 * recorded; `then` of a loss runs only when told. `lease` is the shown pane's.
 */
function rig() {
  const clock = manualClock();
  const page = fakePage();
  const sent: LeaseClientFrame[] = [];
  const losses: ((() => void) | undefined)[] = [];
  let pane = PANE;
  let connected = true;
  let frames: (frame: LeaseServerFrame) => void = () => {};
  const leases = new SessionLeases({
    send: (frame) => { if (connected) sent.push(frame); return connected; },
    listen: (onFrame) => { frames = onFrame; return () => {}; },
  }, clock.timers, page);
  leases.attach({ pane: () => pane, lose: (then) => { losses.push(then); } });
  const requests = (): number[] => sent.flatMap((frame) => (frame.type === "lease-request" && frame.id !== undefined ? [frame.id] : []));
  const lastId = (): number => {
    const last = requests().at(-1);
    if (last === undefined) throw new Error("no lease-request was sent");
    return last;
  };
  return {
    clock, page, sent, losses, lastId, requests,
    get lease(): TypingLease { return leases.lease(pane); },
    setPane: (next: string) => { pane = next; },
    disconnect: () => { connected = false; },
    receive: (frame: LeaseServerFrame) => frames(frame),
    grant: (seq: number, ttl = 1_500, id = lastId()) => frames({ type: "lease-grant", pane_id: PANE, seq, ttl_ms: ttl, id }),
    /** every loss's erase drawn: what each was waiting to send goes */
    erased: () => { for (const then of losses.splice(0)) then?.(); },
  };
}

describe("asking and holding", () => {
  test("the first key asks with an id; the grant answering it holds for its TTL counted from that send, checked at each use", () => {
    const r = rig();
    expect(r.lease.held()).toBe(false);
    r.lease.typing();
    expect(r.sent).toEqual([{ type: "lease-request", pane_id: PANE, id: expect.any(Number) }]);
    r.clock.advance(300);
    r.grant(7);
    expect(r.lease.held()).toBe(true);
    // a throttled page's timers have not run: the expiry is still checked where the permission is used
    r.clock.skip(1_199);
    expect(r.lease.held()).toBe(true);
    r.clock.skip(1);
    expect(r.lease.held()).toBe(false);
  });

  test("its expiry, with typing going on and the renewal unanswered, asks for the erase by itself, then gives the lease back once that is drawn", () => {
    const r = rig();
    r.lease.typing();
    r.grant(7);
    for (let typed = 0; typed < 3; typed++) {
      r.clock.advance(400);
      r.lease.typing();
    }
    r.clock.advance(299);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect(r.losses.length).toBe(1);
    expect(r.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 7 });
  });

  test("an answer naming another request, or none, grants nothing, goes back, and takes the open request with it: the next key asks after the release", () => {
    const r = rig();
    r.lease.typing();
    const id = r.lastId();
    r.receive({ type: "lease-grant", pane_id: PANE, seq: 3, ttl_ms: 1_500, id: id + 1 });
    r.receive({ type: "lease-grant", pane_id: PANE, seq: 4, ttl_ms: 1_500 });
    expect(r.lease.held()).toBe(false);
    expect(r.sent.slice(1)).toEqual([{ type: "lease-release", pane_id: PANE, seq: 3 }, { type: "lease-release", pane_id: PANE, seq: 4 }]);
    // the PC may have renewed seq 3 or 4 for the open request before a release reached it: its answer grants nothing
    r.receive({ type: "lease-grant", pane_id: PANE, seq: 4, ttl_ms: 1_500, id });
    expect(r.lease.held()).toBe(false);
    r.lease.typing();
    expect(r.sent.slice(3)).toEqual([{ type: "lease-request", pane_id: PANE, id: expect.any(Number) }]);
    r.grant(5);
    expect(r.lease.held()).toBe(true);
  });

  test("no grant at or below a seq this connection gave back is ever taken, whichever request it answers", () => {
    const r = rig();
    r.lease.typing();
    r.grant(4);
    r.clock.advance(1_000);
    r.erased();
    r.lease.typing();
    r.grant(4);
    expect(r.lease.held()).toBe(false);
    r.lease.typing();
    r.grant(7);
    expect(r.lease.held()).toBe(true);
  });

  test("an answer that comes after the request was forgotten (a suspension) grants nothing and goes back", () => {
    const r = rig();
    r.lease.typing();
    const id = r.lastId();
    r.page.hide();
    r.grant(9, 1_500, id);
    expect(r.lease.held()).toBe(false);
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 9 });
  });

  test("renews only once half its time went, one request at a time, and a renewal's time counts from its own send", () => {
    const r = rig();
    r.lease.typing();
    r.grant(2);
    r.clock.advance(700);
    r.lease.typing();
    expect(r.sent.filter((frame) => frame.type === "lease-request").length).toBe(1);
    r.clock.advance(50);
    r.lease.typing();
    r.lease.typing();
    expect(new Set(r.requests()).size).toBe(2);
    // the renewal is answered late, at 1400: its 1500 count from 750, so the permission runs to 2250
    r.clock.advance(650);
    r.grant(2);
    r.clock.skip(849);
    expect(r.lease.held()).toBe(true);
    r.clock.skip(1);
    expect(r.lease.held()).toBe(false);
  });

  test("a renewal refused ends the permission at once; so does a lease-end naming the grant", () => {
    const r = rig();
    r.lease.typing();
    r.grant(2);
    r.clock.advance(800);
    r.lease.typing();
    r.receive({ type: "lease-end", pane_id: PANE, reason: "refused", id: r.lastId() });
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);

    const s = rig();
    s.lease.typing();
    s.grant(4);
    s.receive({ type: "lease-end", pane_id: PANE, seq: 3, reason: "ended" });
    expect(s.lease.held()).toBe(true);
    s.receive({ type: "lease-end", pane_id: PANE, seq: 4, reason: "ended" });
    expect([s.lease.held(), s.losses.length]).toEqual([false, 1]);
  });

  test("gives the lease back after a pause in typing, only once the erase is drawn", () => {
    const r = rig();
    r.lease.typing();
    r.grant(6, 60_000);
    r.clock.advance(500);
    r.lease.typing();
    r.clock.advance(999);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
    expect(r.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 6 });
  });
});

describe("surrendering the permission invalidates what is still asked (round 2)", () => {
  test("a renewal in flight when the lease runs out grants nothing when its answer comes", () => {
    const r = rig();
    r.lease.typing();
    r.grant(1);
    r.clock.advance(700);
    r.lease.typing();
    r.clock.advance(700);
    r.lease.typing();
    const renewal = r.lastId();
    r.clock.advance(100);
    r.erased();
    r.grant(1, 1_500, renewal);
    expect(r.lease.held()).toBe(false);
  });

  test("an initial request unanswered when typing stops grants nothing when its answer comes late", () => {
    const r = rig();
    r.lease.typing();
    const id = r.lastId();
    r.clock.advance(1_000);
    r.grant(2, 1_500, id);
    expect(r.lease.held()).toBe(false);
  });

  test("a renewal answered while the erase of a lease given back is still pending is not released ahead of the erase", () => {
    const r = rig();
    r.lease.typing();
    r.grant(5);
    r.clock.advance(800);
    r.lease.typing();
    const renewal = r.lastId();
    r.page.hide();
    r.grant(5, 1_500, renewal);
    expect([r.lease.held(), r.sent.filter((frame) => frame.type === "lease-release")]).toEqual([false, []]);
    r.erased();
    expect(r.sent.filter((frame) => frame.type === "lease-release")).toEqual([{ type: "lease-release", pane_id: PANE, seq: 5 }]);
  });

  test("a new request waits until the lease given back went back: none goes while its erase is pending", () => {
    const r = rig();
    r.lease.typing();
    r.grant(5);
    r.page.hide();
    r.page.document.visibilityState = "visible";
    r.lease.typing();
    expect(r.sent.filter((frame) => frame.type === "lease-request").length).toBe(1);
    r.erased();
    r.lease.typing();
    expect(new Set(r.requests()).size).toBe(2);
  });

  test("a request never answered (its carrier went and came back) is given up once a grant could no longer be timed from it, and a key asks anew", () => {
    const r = rig();
    r.lease.typing();
    for (let typed = 0; typed < 3; typed++) {
      r.clock.advance(500);
      r.lease.typing();
    }
    expect(new Set(r.requests()).size).toBe(2);
  });
});

describe("revoke", () => {
  test("stops at once, and acks with the grant's seq only once the erase is drawn", () => {
    const r = rig();
    r.lease.typing();
    r.grant(8, 60_000);
    r.receive({ type: "lease-revoke", pane_id: PANE, seq: 8 });
    expect(r.lease.held()).toBe(false);
    expect(r.sent.some((frame) => frame.type === "lease-ack")).toBe(false);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-ack", pane_id: PANE, seq: 8 });
    // the grant is gone for good: no renewal of it, and a new key asks anew
    r.lease.typing();
    expect([r.sent.at(-1)?.type, new Set(r.requests()).size]).toEqual(["lease-request", 2]);
  });

  test("a revoke for a pane not shown here acks at once: nothing of that pane is drawn", () => {
    const r = rig();
    r.receive({ type: "lease-revoke", pane_id: "p2", seq: 1 });
    expect([r.sent, r.losses]).toEqual([[{ type: "lease-ack", pane_id: "p2", seq: 1 }], []]);
  });
});

describe("what drops the permission at once", () => {
  for (const [name, away] of [
    ["the page hidden", (r: ReturnType<typeof rig>) => r.page.hide()],
    ["the page frozen", (r: ReturnType<typeof rig>) => r.page.freeze()],
    ["the page hidden away (pagehide)", (r: ReturnType<typeof rig>) => r.page.leave()],
    ["the connection closed or replaced", (r: ReturnType<typeof rig>) => r.lease.drop()],
  ] as const) {
    test(`${name}: no grant is assumed to survive, and the open request is forgotten`, () => {
      const r = rig();
      r.lease.typing();
      r.grant(5);
      r.clock.advance(800);
      r.lease.typing();
      away(r);
      expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
      r.grant(5, 60_000, 2);
      expect(r.lease.held()).toBe(false);
    });
  }

  test("a page shown again is no drop: only one that hides is", () => {
    const r = rig();
    r.lease.typing();
    r.grant(5, 60_000);
    r.page.document.dispatchEvent(new Event("visibilitychange"));
    expect(r.lease.held()).toBe(true);
  });

  test("the elapsed and wall clocks parting (the elapsed one stood still while the page slept) drops it at use", () => {
    const r = rig();
    r.lease.typing();
    r.grant(5, 60_000);
    r.clock.jump(5_000);
    expect(r.lease.held()).toBe(false);
    expect(r.losses.length).toBe(1);
  });

  test("a jump between the request's send and its answer leaves the grant untrusted", () => {
    const r = rig();
    r.lease.typing();
    r.clock.jump(5_000);
    r.grant(5, 60_000);
    expect(r.lease.held()).toBe(false);
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 5 });
  });

  test("another pane shown: the grant is not that pane's, its next key asks for its own, and the first pane's goes back at its pause with nothing to erase", () => {
    const r = rig();
    r.lease.typing();
    r.grant(5, 60_000);
    r.setPane("p2");
    expect(r.lease.held()).toBe(false);
    r.lease.typing();
    r.clock.advance(1_000);
    expect(r.sent.slice(1)).toEqual([{ type: "lease-request", pane_id: "p2", id: expect.any(Number) }, { type: "lease-release", pane_id: PANE, seq: 5 }]);
    expect(r.losses).toEqual([]);
  });

  test("with no connection a key asks nothing, and nothing is held", () => {
    const r = rig();
    r.disconnect();
    r.lease.typing();
    expect([r.sent, r.lease.held()]).toEqual([[], false]);
  });

  test("dispose (the terminal goes, drawing nothing more) gives the lease back and lets go of the page's events and the timers", () => {
    const r = rig();
    r.lease.typing();
    r.grant(5);
    r.lease.dispose();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 5 });
    expect(r.clock.pending()).toBe(0);
    r.page.hide();
    expect(r.losses).toEqual([]);
  });
});
