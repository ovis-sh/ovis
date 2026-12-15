import { describe, expect, it } from "bun:test";
import { WARM_CACHE_RELEASE_MS } from "./terminalPresence.ts";
import { PANE, terminalMountHarness } from "./useTerminalMount.fixture.ts";

describe("terminalPresence warm cached attaches", () => {
  const { mountTerminal, page } = terminalMountHarness();

  function captureWarmTimers() {
    const timers = new Map<number, { delay: number; run: () => void }>();
    let nextId = 10_000;
    const win = page().window;
    const origSetDesc = Object.getOwnPropertyDescriptor(win, "setTimeout");
    const origClearDesc = Object.getOwnPropertyDescriptor(win, "clearTimeout");
    const origSet = Reflect.get(win, "setTimeout") as typeof win.setTimeout;
    const origClear = Reflect.get(win, "clearTimeout") as typeof win.clearTimeout;
    Object.defineProperty(win, "setTimeout", {
      configurable: true,
      value: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if (delay === WARM_CACHE_RELEASE_MS) {
          const id = nextId++;
          timers.set(id, { delay, run: () => fn(...args) });
          return id;
        }
        return Reflect.apply(origSet, win, [fn, delay, ...args]);
      },
    });
    Object.defineProperty(win, "clearTimeout", {
      configurable: true,
      value: (id?: Parameters<typeof origClear>[0] | number) => {
        if (typeof id === "number" && timers.delete(id)) return;
        origClear.call(win, id as Parameters<typeof origClear>[0]);
      },
    });
    return {
      timers,
      restore: () => {
        if (origSetDesc) Object.defineProperty(win, "setTimeout", origSetDesc);
        else Object.defineProperty(win, "setTimeout", { configurable: true, value: origSet });
        if (origClearDesc) Object.defineProperty(win, "clearTimeout", origClearDesc);
        else Object.defineProperty(win, "clearTimeout", { configurable: true, value: origClear });
      },
    };
  }

  async function mountWithRelease(extra: Parameters<typeof mountTerminal>[0] = {}) {
    const releasedRef = { current: false };
    const mounted = await mountTerminal({
      cols: 80,
      rows: 24,
      ...extra,
      deps: {
        releasedRef,
        setReleased: (next: boolean) => { releasedRef.current = next; },
        ...extra.deps,
      },
    });
    return mounted;
  }

  it("keeps a cached tab warmly attached with keep_size until grace expiry and switches back without detach or re-attach", async () => {
    const captured = captureWarmTimers();
    try {
      const { ws, deps, receivePty, term } = await mountWithRelease();
      await receivePty("hello warm");
      const before = ws.sent.length;

      // Tab moves to cache while window stays in use.
      deps.cachedRef.current = true;
      deps.presentedRef.current = false;
      deps.shownRef.current = false;
      deps.presentationRef.current();

      const cachedFrames = ws.sent.slice(before).map((frame) => frame.type);
      expect(cachedFrames).not.toContain("detach");
      expect(cachedFrames).toContain("release-size");
      expect(deps.releasedRef.current).toBe(false);
      expect(deps.socketRef.current!.keepsSize(PANE)).toBe(true);
      expect(captured.timers.size).toBe(1);

      // Returning before grace expiry cancels the timer and reclaims size without detach/unwatch/attach.
      const beforeReturn = ws.sent.length;
      deps.cachedRef.current = false;
      deps.presentedRef.current = true;
      deps.shownRef.current = true;
      deps.presentationRef.current();

      const returnFrames = ws.sent.slice(beforeReturn).map((frame) => frame.type);
      expect(returnFrames).not.toContain("detach");
      expect(returnFrames).not.toContain("unwatch");
      expect(returnFrames).not.toContain("attach");
      expect(captured.timers.size).toBe(0);
      expect(deps.releasedRef.current).toBe(false);
      expect(deps.socketRef.current!.keepsSize(PANE)).toBe(false);
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("hello warm");
    } finally {
      captured.restore();
    }
  });

  it("detaches a warmly cached tab once the grace timer expires", async () => {
    const captured = captureWarmTimers();
    try {
      const { ws, deps } = await mountWithRelease();
      const before = ws.sent.length;
      deps.cachedRef.current = true;
      deps.presentedRef.current = false;
      deps.shownRef.current = false;
      deps.presentationRef.current();

      expect(ws.sent.slice(before).some((frame) => frame.type === "detach")).toBe(false);
      expect(captured.timers.size).toBe(1);
      const timer = [...captured.timers.values()][0]!;
      captured.timers.clear();
      timer.run();

      expect(ws.sent.slice(before).some((frame) => frame.type === "detach")).toBe(true);
      expect(deps.releasedRef.current).toBe(true);
    } finally {
      captured.restore();
    }
  });

  it("detaches immediately when releaseAway is enabled to preserve TUI size safety", async () => {
    const captured = captureWarmTimers();
    try {
      const { ws, deps } = await mountWithRelease({ deps: { releaseAwayRef: { current: true } } });
      const before = ws.sent.length;
      deps.cachedRef.current = true;
      deps.presentedRef.current = false;
      deps.shownRef.current = false;
      deps.presentationRef.current();

      expect(ws.sent.slice(before).some((frame) => frame.type === "detach")).toBe(true);
      expect(deps.releasedRef.current).toBe(true);
      expect(captured.timers.size).toBe(0);
    } finally {
      captured.restore();
    }
  });

  it("detaches a warmly cached tab immediately on window blur or hide", async () => {
    const captured = captureWarmTimers();
    try {
      const { ws, deps } = await mountWithRelease();
      deps.cachedRef.current = true;
      deps.presentedRef.current = false;
      deps.shownRef.current = false;
      deps.presentationRef.current();
      expect(deps.releasedRef.current).toBe(false);
      expect(captured.timers.size).toBe(1);

      const beforeBlur = ws.sent.length;
      deps.leaveRef.current();
      expect(ws.sent.slice(beforeBlur).some((frame) => frame.type === "detach")).toBe(true);
      expect(deps.releasedRef.current).toBe(true);
      expect(captured.timers.size).toBe(0);
    } finally {
      captured.restore();
    }
  });
});
