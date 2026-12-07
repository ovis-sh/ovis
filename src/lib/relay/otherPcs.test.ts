import { expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage } from "../page.fixture.ts";
import type { Machine } from "../../../shared/machines.ts";
import { ACCOUNT_REREAD_MS, NO_ROSTER_MS, OtherPcs, otherPcId, RETRY_MS, useAccountOtherPcs, type OtherPcEvents, type OtherPcTransport } from "./otherPcs.ts";

it("reads the account's PCs again each minute while the list is in sight in a shown window, and stops once it is out of sight", async () => {
  let reads = 0;
  const none: readonly never[] = [];
  const pcs = { subscribe: () => () => {}, accountPcs: () => none, readAccount: async () => { reads += 1; } } as unknown as OtherPcs;
  function Probe({ shown }: { readonly shown: boolean }) {
    useAccountOtherPcs(pcs, shown);
    return null;
  }
  // the minute's timer, run by the test; every other timer runs as it would
  const minute = new Map<number, () => void>();
  const originalSet = globalThis.setInterval, originalClear = globalThis.clearInterval;
  const set = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== ACCOUNT_REREAD_MS) return originalSet(callback, ms, ...rest);
    minute.set(1e9 + minute.size, callback);
    return 1e9 + minute.size - 1;
  }) as unknown as typeof setInterval);
  const clear = spyOn(globalThis, "clearInterval").mockImplementation(((id?: number) => { if (!minute.delete(id!)) originalClear(id); }) as typeof clearInterval);
  const page = openPage();
  let hidden = false;
  Object.defineProperty(page.window.document, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
  try {
    await page.render(createElement(Probe, { shown: true }));
    expect({ reads, timers: minute.size }).toEqual({ reads: 1, timers: 1 });
    await act(async () => { [...minute.values()][0]!(); });
    expect(reads).toBe(2);
    hidden = true;
    await act(async () => { [...minute.values()][0]!(); });
    expect(reads).toBe(2);
    await page.render(createElement(Probe, { shown: false }));
    expect(minute.size).toBe(0);
  } finally {
    await page.close();
    set.mockRestore();
    clear.mockRestore();
  }
});

/** A list whose timers the test runs, and whose sessions to `pc1` open at once and stay silent until the test speaks for them. */
function silentSessions() {
  let now = 0;
  const timers: { at: number; run: () => void; off: boolean }[] = [];
  const sessions: { closed: number; events: OtherPcEvents | null }[] = [];
  const pcs = new OtherPcs({
    open: async () => {
      const session = { closed: 0, events: null as OtherPcEvents | null };
      sessions.push(session);
      return { route: "relay", close: () => { session.closed += 1; }, fetch: async () => Response.json({}) } as unknown as OtherPcTransport;
    },
    events: (_machineId, _transport, events) => { sessions.at(-1)!.events = events; return () => {}; },
    hidden: () => false, onVisibility: () => () => {},
    setTimeout: (run, ms) => { const timer = { at: now + ms, run, off: false }; timers.push(timer); return () => { timer.off = true; }; },
    storage: null, foldKey: (machineId) => machineId,
  });
  // an open settles over a few promise turns (open, then the session's own health read): this lets them all run
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((timer) => !timer.off && timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      now = due.at; due.off = true; due.run();
      await settle();
    }
    now = end;
  };
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh" }]);
  pcs.setInUse(otherPcId("pc1"));
  return { pcs, sessions, settle, advance, row: () => pcs.rows().find((row) => row.id === otherPcId("pc1")) };
}

const desk: Machine = { id: "local", name: "Desk", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };

it("closes a session that sends no roster within NO_ROSTER_MS, tries twice more, then leaves the PC to its link with the reason", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { pcs, sessions, settle, advance, row } = silentSessions();
    await settle();
    expect(sessions.length).toBe(1);
    await advance(NO_ROSTER_MS - 1);
    expect(sessions.map((session) => session.closed)).toEqual([0]);
    await advance(1);
    // the session is closed and its slot given back, as for one that did not open
    expect(sessions.map((session) => session.closed)).toEqual([1]);
    await advance(RETRY_MS[0]);
    await advance(NO_ROSTER_MS);
    await advance(RETRY_MS[1]);
    await advance(NO_ROSTER_MS);
    expect(sessions.map((session) => session.closed)).toEqual([1, 1, 1]);
    expect({ row: row(), failure: pcs.failure("pc1") }).toEqual({ row: undefined, failure: "pc-unresponsive" });
    // nothing opens it again by itself
    await advance(60_000);
    expect(sessions.length).toBe(3);

    // Check again: a session that sends its roster in time keeps it
    pcs.retry("pc1");
    await settle();
    expect({ sessions: sessions.length, failure: pcs.failure("pc1") }).toEqual({ sessions: 4, failure: undefined });
    sessions[3]!.events!.live(true);
    sessions[3]!.events!.machines([desk]);
    await advance(NO_ROSTER_MS);
    expect({ closed: sessions[3]!.closed, state: row()?.state }).toEqual({ closed: 0, state: "connected" });
  } finally { warn.mockRestore(); }
});

it("marks a row whose roster comes from reads rather than a live stream, and drops the mark when the stream is back", async () => {
  const { sessions, settle, row } = silentSessions();
  await settle();
  const events = sessions[0]!.events!;
  events.live(true);
  events.machines([desk]);
  expect(row()?.polling).toBeUndefined();
  events.polling(true);
  expect({ state: row()?.state, polling: row()?.polling }).toEqual({ state: "connected", polling: true });
  events.polling(false);
  expect(row()?.polling).toBeUndefined();
});

it("tells its subscribers once the account's PCs were first read, an empty read and a failed one too, so a list waiting on them goes on", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const fails of [false, true]) {
      const pcs = new OtherPcs({
        open: async () => { throw new Error("no session in this test"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
        setTimeout: () => () => {}, storage: null, foldKey: (machineId) => machineId,
        account: { rows: () => [], read: async () => { if (fails) throw new Error("the account service did not answer"); } },
      });
      let told = 0;
      pcs.subscribe(() => { told += 1; });
      expect(pcs.accountSettled()).toBe(false);
      await pcs.readAccount();
      expect({ settled: pcs.accountSettled(), told }).toEqual({ settled: true, told: 1 });
    }
  } finally { warn.mockRestore(); }
});
