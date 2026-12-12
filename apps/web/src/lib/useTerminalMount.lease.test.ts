import { describe, expect, it } from "bun:test";
import { act } from "react";
import { manualClock } from "./terminalInput/predict.test-support.ts";
import { PANE, terminalMountHarness } from "./useTerminalMount.fixture.ts";

describe("typing drawn ahead of its echo under the PC's typing lease", () => {
  const { mountTerminal, flushRaf } = terminalMountHarness();

  /** a PC that grants the lease: "l" asked for it (that line given up), Enter drew a new prompt, "s" began the epoch there, "x" is drawn */
  async function leasedLine() {
    const clock = manualClock();
    const mounted = await mountTerminal({ deps: { predictiveEchoRef: { current: { mode: "always", underline: true } }, leaseTimers: clock.timers } });
    const { term, ws, host, receivePty } = mounted;
    const snapshot = { workspaces: [], panes: [], agents: [], layouts: [] };
    await act(async () => { ws.receive({ type: "snapshot", snapshot, features: ["input-receipt", "input-ledger", "typing-lease"] }); });
    const shown = () => [...host.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent);
    const leaseFrames = () => ws.sent.filter((frame) => frame.type.startsWith("lease-"));
    await receivePty("\x1b[?2004h$ ");
    term.input("l");
    const asked = leaseFrames().at(-1);
    expect(asked).toEqual({ type: "lease-request", pane_id: PANE, id: expect.any(Number) });
    await act(async () => { ws.receive({ type: "lease-grant", pane_id: PANE, seq: 1, ttl_ms: 1_500, id: asked!.id }); });
    await receivePty("l");
    term.input("\r");
    await receivePty("\x1b[?2004l\r\n\x1b[?2004h$ ");
    term.input("s");
    flushRaf();
    expect(shown()).toEqual([]);
    await receivePty("s");
    term.input("x");
    flushRaf();
    expect(shown()).toEqual(["x"]);
    return { ...mounted, clock, shown, leaseFrames };
  }

  it("a revoke erases in the next frame, and the ack leaves only once that frame is drawn", async () => {
    const { ws, shown, leaseFrames } = await leasedLine();
    await act(async () => { ws.receive({ type: "lease-revoke", pane_id: PANE, seq: 1 }); });
    expect([shown(), leaseFrames().filter((frame) => frame.type === "lease-ack")]).toEqual([["x"], []]);
    flushRaf();
    expect([shown(), leaseFrames().at(-1)]).toEqual([[], { type: "lease-ack", pane_id: PANE, seq: 1 }]);
  });

  it("output stamped as another writer's ends the epoch as it arrives, before it is parsed", async () => {
    const { ws, shown } = await leasedLine();
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "q", writes: { through: 9, foreign: true } }); });
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("a page frozen drops the lease: the next frame erases, and the lease goes back after it", async () => {
    const { shown, leaseFrames } = await leasedLine();
    document.dispatchEvent(new Event("freeze"));
    flushRaf();
    expect([shown(), leaseFrames().at(-1)]).toEqual([[], { type: "lease-release", pane_id: PANE, seq: 1 }]);
  });

  it("a lost connection drops the lease, and the next frame erases", async () => {
    const { ws, shown } = await leasedLine();
    await act(async () => { ws.lose(); });
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("the grant's time runs out at its use, though no timer ran", async () => {
    const { term, clock, shown } = await leasedLine();
    clock.skip(1_500);
    term.refresh();
    flushRaf();
    expect(shown()).toEqual([]);
  });

  it("a PC that grants no lease is asked for none", async () => {
    const { term, ws, receivePty } = await mountTerminal({ deps: { predictiveEchoRef: { current: { mode: "always", underline: true } } } });
    await receivePty("\x1b[?2004h$ ");
    term.input("l");
    await receivePty("l");
    term.input("s");
    flushRaf();
    expect(ws.sent.filter((frame) => frame.type.startsWith("lease-"))).toEqual([]);
  });
});
