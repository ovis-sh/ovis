import { afterEach, describe, expect, it } from "bun:test";
import { HerdrError } from "../herdr/client.ts";
import { MIRROR_MAX_CONCURRENT, MirrorReadScheduler, MirrorSession } from "./mirror.ts";

const sessions: MirrorSession[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.kill();
});

async function until(check: () => boolean, label: string, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for: ${label}`);
    await Bun.sleep(5);
  }
}

describe("MirrorSession backpressure, pause, and recovery (#5616)", () => {
  it("bounds concurrent in-flight reads across 32 slow mirrored panes and recovers cleanly once latency drops", async () => {
    const paneCount = 32;
    let inFlight = 0;
    let peakInFlight = 0;
    let slow = true;
    const screens = Array.from({ length: paneCount }, (_, i) => `pane-${i}-initial`);
    const latest = Array.from({ length: paneCount }, () => "");

    for (let i = 0; i < paneCount; i++) {
      const session = new MirrorSession({
        cols: 80,
        rows: 24,
        activeMs: 15,
        idleMs: 40,
        read: async () => {
          inFlight++;
          if (inFlight > peakInFlight) peakInFlight = inFlight;
          try {
            await Bun.sleep(slow ? 35 : 1);
            return screens[i]!;
          } finally {
            inFlight--;
          }
        },
        write: async () => {},
        mark: () => 0,
        onData: (frame) => { latest[i] = frame; },
        onExit: () => {},
      });
      sessions.push(session);
    }

    // Let all 32 panes cycle through slow reads and verify event-loop turns are not starved.
    let ticksDuringSlow = 0;
    const probe = setInterval(() => { ticksDuringSlow++; }, 10);
    try {
      await until(() => latest.every((frame, i) => frame.includes(`pane-${i}-initial`)), "all 32 panes deliver initial screen", 5_000);
    } finally {
      clearInterval(probe);
    }

    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(ticksDuringSlow).toBeGreaterThan(0);

    // Drop latency and update every pane: all 32 panes recover and deliver fresh screens.
    slow = false;
    for (let i = 0; i < paneCount; i++) screens[i] = `pane-${i}-recovered`;
    await until(() => latest.every((frame, i) => frame.includes(`pane-${i}-recovered`)), "all 32 panes deliver recovered screen", 4_000);
    expect(peakInFlight).toBeLessThanOrEqual(4);
  });

  it("never stacks concurrent reads on one slow pane across repeated pokes and delivers the follow-up screen", async () => {
    let inFlight = 0;
    let peak = 0;
    let reads = 0;
    const firstGate = Promise.withResolvers<void>();
    let screen = "before";
    const frames: string[] = [];

    const session = new MirrorSession({
      cols: 80,
      rows: 24,
      activeMs: 20,
      idleMs: 60,
      echoMs: 5,
      read: async () => {
        reads++;
        inFlight++;
        if (inFlight > peak) peak = inFlight;
        try {
          if (reads === 1) await firstGate.promise;
          return screen;
        } finally {
          inFlight--;
        }
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    await until(() => reads === 1, "first read started");
    screen = "after-pokes";
    session.poke();
    session.poke();
    session.poke();
    await Bun.sleep(20);
    expect(reads).toBe(1);
    expect(peak).toBe(1);

    firstGate.resolve();
    await until(() => frames.some((frame) => frame.includes("after-pokes")), "follow-up read delivered");
    expect(peak).toBe(1);
  });

  it("stops issuing pane reads while paused and resumes screen delivery immediately on resume", async () => {
    let reads = 0;
    let screen = "initial";
    const frames: string[] = [];

    const session = new MirrorSession({
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 30,
      echoMs: 5,
      read: async () => {
        reads++;
        return screen;
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    await until(() => frames.some((frame) => frame.includes("initial")), "initial screen delivered");
    session.pause();
    const readsAtPause = reads;
    screen = "updated-while-paused";
    session.poke();
    await Bun.sleep(120);
    expect(reads).toBe(readsAtPause);

    session.resume();
    await until(() => frames.some((frame) => frame.includes("updated-while-paused")), "updated screen delivered on resume");
    expect(reads).toBeGreaterThan(readsAtPause);
  });

  it("backs off on transient timeout errors and recovers cleanly once reads succeed again", async () => {
    let reads = 0;
    let fail = true;
    let exited = false;
    const readTimes: number[] = [];
    const frames: string[] = [];

    const session = new MirrorSession({
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 25,
      echoMs: 5,
      read: async () => {
        reads++;
        readTimes.push(Date.now());
        if (fail) throw new HerdrError("timeout", "herdr pane.read timed out");
        return "recovered-after-timeout";
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => { exited = true; },
    });
    sessions.push(session);

    await until(() => reads >= 3, "three transient timeout attempts");
    expect(exited).toBe(false);
    // Second retry interval should back off past the first idleMs interval.
    const firstGap = readTimes[1]! - readTimes[0]!;
    const secondGap = readTimes[2]! - readTimes[1]!;
    expect(secondGap).toBeGreaterThan(firstGap);

    fail = false;
    session.poke();
    await until(() => frames.some((frame) => frame.includes("recovered-after-timeout")), "screen delivered after recovery");
    expect(exited).toBe(false);
  });

  it("issues zero pane reads for unwatched panes (startPaused / hasViewers) and delivers immediately once a viewer returns", async () => {
    let watching = false;
    let reads = 0;
    let screen = "first-viewer";
    const frames: string[] = [];

    const session = new MirrorSession({
      paneId: "unwatched-pane",
      startPaused: true,
      hasViewers: () => watching,
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 30,
      echoMs: 5,
      read: async () => {
        reads++;
        return screen;
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    // Calling resume() while hasViewers() is still false must not start polling.
    session.resume();
    session.poke();
    await Bun.sleep(90);
    expect(reads).toBe(0);
    expect(frames).toEqual([]);

    // Viewer attaches and resumes.
    watching = true;
    session.resume();
    await until(() => frames.some((frame) => frame.includes("first-viewer")), "initial screen delivered when viewer joins");

    // Viewer disappears: polling stops automatically with zero further reads.
    watching = false;
    await Bun.sleep(40);
    const readsAfterLeaving = reads;
    screen = "after-reconnect";
    await Bun.sleep(100);
    expect(reads).toBe(readsAfterLeaving);

    // Reconnecting viewer joins and resumes delivery immediately.
    watching = true;
    session.resume();
    await until(() => frames.some((frame) => frame.includes("after-reconnect")), "screen delivered after reconnect");
    expect(reads).toBeGreaterThan(readsAfterLeaving);
  });

  it("cancels queued reads when paused before a scheduler slot opens and prioritizes urgent pokes", async () => {
    const scheduler = new MirrorReadScheduler({ maxConcurrent: 1 });
    const blocker = Promise.withResolvers<string>();
    const order: string[] = [];

    const first = scheduler.enqueue(async () => {
      order.push("first");
      return await blocker.promise;
    }, { key: "p1" });

    const cancelled = scheduler.enqueue(async () => {
      order.push("cancelled");
      return "should-not-run";
    }, { key: "p2" });

    const normal = scheduler.enqueue(async () => {
      order.push("normal");
      return "normal-done";
    }, { key: "p3" });

    // Coalescing a duplicate key while queued cancels the earlier queued entry and inherits urgency.
    const coalescedOld = scheduler.enqueue(async () => {
      order.push("coalesced-old");
      return "stale";
    }, { key: "p4" });
    const coalescedNew = scheduler.enqueue(async () => {
      order.push("urgent-p4");
      return "fresh";
    }, { key: "p4", urgent: true });

    expect(scheduler.inFlight).toBe(1);
    expect(cancelled.cancelQueued()).toBe(true);
    expect(await cancelled.promise).toEqual({ cancelled: true });
    expect(await coalescedOld.promise).toEqual({ cancelled: true });

    blocker.resolve("first-done");
    expect(await first.promise).toEqual({ cancelled: false, value: "first-done" });
    expect(await coalescedNew.promise).toEqual({ cancelled: false, value: "fresh" });
    expect(await normal.promise).toEqual({ cancelled: false, value: "normal-done" });
    expect(order).toEqual(["first", "urgent-p4", "normal"]);
    expect(scheduler.inFlight).toBe(0);
    expect(scheduler.queued).toBe(0);
    expect(MIRROR_MAX_CONCURRENT).toBe(4);
  });
});
