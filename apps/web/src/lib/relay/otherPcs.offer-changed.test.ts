import { afterEach, expect, it, spyOn } from "bun:test";
import { SecurityOfferChangedError } from "../../../../../packages/mux/relay-channel.ts";
import { reofferOnEvidence } from "./pcHub.ts";
import { OtherPcs, otherPcId, type AccountOtherPc, type OtherPcTransport } from "./otherPcs.ts";

/**
 * DESIGN 2.3, the guard on 4012, on the sidebar's other PCs: a changed security offer is final for that PC. Neither the
 * list's retry timer, nor a newer answered check, nor a newer read of the account opens it again; only Check again does.
 */

const restores: (() => void)[] = [];
afterEach(() => { for (const restore of restores.splice(0)) restore(); });

const accountRow: AccountOtherPc = { server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", server_public_key: "key", open: true, off: false } as AccountOtherPc;

/** A sidebar whose timers the test runs, and whose opens of `pc1` do what `next` says, one by one. */
function sidebar(next: (fatal: (error: Error) => void, refused: () => void, signal: AbortSignal) => Promise<OtherPcTransport>) {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  restores.push(() => warn.mockRestore());
  let now = 0;
  const timers: { at: number; run: () => void; off: boolean }[] = [];
  let opens = 0;
  let last: Promise<OtherPcTransport> | undefined;
  let hidden = false;
  let visibility: (() => void) | undefined;
  const pcs = new OtherPcs({
    open: (_serverId, signal, fatal, refused) => { opens += 1; last = next(fatal, refused ?? (() => {}), signal); return last; },
    events: () => () => {},
    hidden: () => hidden, onVisibility: (listener) => { visibility = listener; return () => {}; },
    setTimeout: (run, ms) => { const timer = { at: now + ms, run, off: false }; timers.push(timer); return () => { timer.off = true; }; },
    storage: null, foldKey: (machineId) => machineId,
    account: { rows: () => [accountRow], read: async () => true },
  });
  const advance = (ms: number): void => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((timer) => !timer.off && timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      now = due.at; due.off = true; due.run();
    }
    now = end;
  };
  const failed = (): Promise<void> => new Promise((resolve) => {
    const stop = pcs.subscribe(() => { if (pcs.failure("pc1") !== undefined) { stop(); resolve(); } });
    if (pcs.failure("pc1") !== undefined) { stop(); resolve(); }
  });
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh" }]);
  pcs.setInUse(otherPcId("pc1"));
  // the list's own handler of an open is registered on its promise first: awaiting it after runs after that handler
  const setHidden = (now: boolean): void => { hidden = now; visibility?.(); };
  return { pcs, advance, failed, setHidden, opens: () => opens, opened: () => last! };
}

/** Everything that offers a failed PC again by itself: its timers, a newer answered check, a newer account read. */
async function everyAutomaticWay(run: ReturnType<typeof sidebar>): Promise<void> {
  run.advance(120_000);
  run.pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", check: { kind: "answered" } }]);
  run.pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", check: { kind: "answered" } }]);
  await run.pcs.readAccount();
  await run.pcs.readAccount();
  run.advance(120_000);
}

it("never opens a PC again by itself after its open was refused for a changed security offer, and opens it on Check again", async () => {
  const run = sidebar(async () => { throw new SecurityOfferChangedError("relay"); });
  await run.failed();
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
  run.pcs.retry("pc1");
  expect(run.opens()).toBe(2);
});

it("never opens a PC again by itself after a live session's reconnect was refused for a changed security offer", async () => {
  let fatal: ((error: Error) => void) | undefined;
  const transport = { route: "relay", close: () => {}, fetch: async () => Response.json({}) } as unknown as OtherPcTransport;
  const run = sidebar(async (end) => { fatal = end; return transport; });
  await run.opened();
  expect(run.pcs.transportOf(otherPcId("pc1"))).toBe(transport);
  fatal!(new SecurityOfferChangedError("relay"));
  await run.failed();
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
});

it("keeps the one direct try after the relay changed the offer through a page hidden and shown again, and its failure stays final", async () => {
  const direct = Promise.withResolvers<OtherPcTransport>();
  let aborted = false;
  const run = sidebar((_fatal, refused, signal) => {
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    // the relay refused this open for a changed offer, and its one direct try runs now
    refused();
    return direct.promise;
  });
  run.setHidden(true);
  run.setHidden(false);
  run.setHidden(true);
  expect({ opens: run.opens(), aborted }).toEqual({ opens: 1, aborted: false });
  direct.reject(new SecurityOfferChangedError("relay"));
  await run.failed();
  run.setHidden(false);
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
});

/** A session the sidebar holds, whose carrier the test drops and brings back (Transport route, onRouteChange). */
function heldSession() {
  let route: "relay" | undefined = "relay";
  let closed = 0;
  const listeners = new Set<() => void>();
  const transport = {
    get route() { return route; },
    onRouteChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    close: () => { closed += 1; }, fetch: async () => Response.json({}),
  } as unknown as OtherPcTransport;
  const carrier = (up: boolean): void => { route = up ? "relay" : undefined; for (const listener of [...listeners]) listener(); };
  return { transport, carrier, closed: () => closed };
}

// Sol, PR 11 final review: a reconnect of a session already up, not only a first open, keeps its one direct try
it("keeps the one direct try of a session's reconnect after the relay refused through hide and show, and its end stays final", async () => {
  const session = heldSession();
  let fatal: ((error: Error) => void) | undefined;
  let refused: (() => void) | undefined;
  const run = sidebar(async (end, refuse) => { fatal = end; refused = refuse; return session.transport; });
  await run.opened();
  session.carrier(false);
  refused!();
  run.setHidden(true);
  run.setHidden(false);
  run.setHidden(true);
  expect({ opens: run.opens(), closed: session.closed() }).toEqual({ opens: 1, closed: 0 });
  fatal!(new SecurityOfferChangedError("relay"));
  await run.failed();
  run.setHidden(false);
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
});

it("lets a reconnect whose direct try came up be closed and opened again as the page is hidden and shown", async () => {
  const session = heldSession();
  let refused: (() => void) | undefined;
  const run = sidebar(async (_end, refuse) => { refused = refuse; return session.transport; });
  await run.opened();
  session.carrier(false);
  refused!();
  run.setHidden(true);
  expect(session.closed()).toBe(0);
  session.carrier(true);
  expect(session.closed()).toBe(1);
  run.setHidden(false);
  expect(run.opens()).toBe(2);
});

it("offers a refused PC again on no evidence, on the page or in a desktop window", () => {
  for (const adapter of ["page", "desktop"] as const) expect(reofferOnEvidence(adapter, "offer-changed", true)).toBe(false);
  expect(reofferOnEvidence("page", "pc-offline", true)).toBe(true);
});
