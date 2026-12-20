import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { GlyphWarmup, hasWideLead, resetWarmupCacheForTest, type IdleDeadlineLike } from "./glyphWarmup.ts";

afterEach(() => {
  resetWarmupCacheForTest();
});

describe("hasWideLead", () => {
  test("returns false for pure ASCII at every byte offset alignment", () => {
    const raw = new TextEncoder().encode("0123456789abcdef plain ASCII log line\r\n");
    for (let offset = 0; offset < 4; offset++) {
      expect(hasWideLead(raw.subarray(offset))).toBe(false);
    }
  });

  test("returns true when UTF-8 contains Hangul, Han, or Kana lead bytes (>= 0xE1)", () => {
    expect(hasWideLead(new TextEncoder().encode("prefix \uAC00 suffix"))).toBe(true);
    expect(hasWideLead(new TextEncoder().encode("abc\u4E2D"))).toBe(true);
    expect(hasWideLead(new TextEncoder().encode("\u3042"))).toBe(true);
    // 2-byte Latin accented character (lead 0xC3 < 0xE1) does not trigger wide warmup.
    expect(hasWideLead(new TextEncoder().encode("caf\u00e9"))).toBe(false);
  });
});

describe("GlyphWarmup", () => {
  test("skips pure ASCII without scheduling idle work and warms wide chars in 2-char slices", () => {
    const win = new Window();
    const raw = win.document.createElement("div");
    win.document.body.appendChild(raw);
    const screen = raw as unknown as HTMLElement;

    let scheduled: ((deadline: IdleDeadlineLike) => void) | null = null;
    let cancelled = 0;
    const warmup = new GlyphWarmup(
      screen,
      () => "14px monospace",
      (work) => {
        scheduled = work;
        return () => {
          cancelled++;
          scheduled = null;
        };
      },
    );

    // Pure ASCII does not schedule any idle work.
    warmup.note(new TextEncoder().encode("echo hello world\r\n"));
    expect(warmup.pendingCount).toBe(0);
    expect(scheduled).toBeNull();

    // 5 distinct Hangul syllables queued, duplicates ignored.
    warmup.note(new TextEncoder().encode("\uAC00\uB098\uB2E4\uB77C\uB9C8\uAC00\uB098"));
    expect(warmup.pendingCount).toBe(5);
    expect(scheduled).not.toBeNull();

    // One idle slice with budget for 1 batch (2 chars) leaves 3 queued and zero stray DOM nodes.
    let calls = 0;
    const run = scheduled!;
    scheduled = null;
    run({ timeRemaining: () => (calls++ < 2 ? 20 : 5) });
    expect(warmup.warmedCount).toBe(2);
    expect(warmup.pendingCount).toBe(3);
    expect(screen.childNodes.length).toBe(0);
    expect(scheduled).not.toBeNull();

    // Duplicate chars in another noteText call are already in the per-font warmed cache.
    warmup.noteText("\uAC00\uB098\uBC14");
    expect(warmup.pendingCount).toBe(4);

    // stop() clears queued chars and cancels pending idle callback.
    warmup.stop();
    expect(warmup.pendingCount).toBe(0);
    expect(cancelled).toBe(1);
    void win.close();
  });

  test("handles multi-byte UTF-8 Hangul sequences split across byte chunks", () => {
    const win = new Window();
    const raw = win.document.createElement("div");
    win.document.body.appendChild(raw);
    const screen = raw as unknown as HTMLElement;

    const warmup = new GlyphWarmup(screen, () => "14px monospace", () => () => {});
    const bytes = new TextEncoder().encode("ok \uD55C\uAE00!");
    // Split right inside the 3-byte UTF-8 encoding of U+D55C (bytes 3..5)
    warmup.note(bytes.subarray(0, 4));
    warmup.note(bytes.subarray(4));
    expect(warmup.pendingCount).toBe(2);
    expect(warmup.drainSync()).toBe(2);
    expect(warmup.warmedCount).toBe(2);
    expect(screen.childNodes.length).toBe(0);
    warmup.stop();
    void win.close();
  });
});
