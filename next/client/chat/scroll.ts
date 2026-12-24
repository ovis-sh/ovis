import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { offBy } from "../moves.ts";

/** So near the end, a reader is at the end and stays there. */
const NEAR = 32;

/** Where somebody left a chat above its end: the first row on the screen, and how far below the edge it stood. */
const places = new Map<string, { row: string; below: number }>();

/**
 * Keeps what is read where it is, and by `key` where it was, until the page is closed. The chat hangs on its lower end (`flex-direction: column-reverse`), so its newest
 * line is in place without a script, and older ones that come in above move nothing. Only what grows below a reader has
 * to be made up for: the first row on the screen is remembered, and put back where it was. `settle` does so at once, for
 * whoever is about to change the rows.
 */
export function useReading(scroller: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, key: string | null): { atEnd: boolean; onScroll: () => void; toEnd: () => void; settle: () => boolean } {
  const [now, setNow] = useState({ key, end: true });
  /** Where it was left holds from the first moment on. */
  const atEnd = now.key === key ? now.end : key === null || !places.has(key);
  const setAtEnd = useCallback((end: boolean): void => setNow((now) => now.key === key && now.end === end ? now : { key, end }), [key]);
  /** The first row on the screen, and where it stood while the box was scrolled to `at`, and could be as far as `last`. */
  const held = useRef<{ row: Element; top: number; at: number; last: number } | null>(null);

  const hold = useCallback((): void => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    const end = box.scrollTop > -NEAR;
    setAtEnd(end);
    const edge = box.getBoundingClientRect().top, row = end ? undefined : firstBelow(rows.children, edge), top = row ? topOf(row) : 0;
    held.current = row ? { row, top, at: box.scrollTop, last: lastOf(box) } : null;
    const id = row instanceof HTMLElement ? row.dataset["id"] : undefined;
    if (key !== null) if (id) places.set(key, { row: id, below: top - topOf(box) }); else places.delete(key);
  }, [scroller, content, key, setAtEnd]);

  /** Whatever the held row moved beyond what was scrolled, something below it grew or shrank. Says whether anybody scrolled. */
  const settle = useCallback((): boolean => {
    const box = scroller.current, now = held.current;
    if (!box || !now) return true;
    const { row, top, at, last } = now;
    // it became another one, as a stretch of work that goes on further up
    if (!row.isConnected) { hold(); return false; }
    // rows are taken for higher than they are until they come near. Where they turn out lower there can be less to scroll
    // than up to here, and the browser goes back to where that ends: nobody scrolled so far, but for a bounce past the end
    const end = lastOf(box), to = box.scrollTop, taken = to <= end + 1 ? Math.max(0, to - Math.max(at, last)) : 0;
    const scrolled = to - at - taken, wanted = top - scrolled, moved = topOf(row) - wanted;
    if (Math.abs(moved) < 2 && taken === 0) return Math.abs(scrolled) >= 1;
    if (Math.abs(moved) >= 2) box.scrollTop += moved;
    // the wanted place and not the one it got: WebKit scrolls by whole pixels, and what it drops would add up. And what
    // cannot be reached at the very beginning can be once older ones have come in
    held.current = { row, top: wanted, at: box.scrollTop, last: lastOf(box) };
    return Math.abs(scrolled) >= 1;
  }, [scroller, hold]);

  // a scroll can be told before the growth of the same moment is: to hold the row where it is now would lose its place
  const onScroll = useCallback((): void => {
    // where only `settle` or the browser scrolled, the place that is wanted stays the same, also one out of reach for now.
    // The rows that this brought near have their own height only by now
    if (settle() || (scroller.current?.scrollTop ?? 0) > -NEAR) hold();
  }, [scroller, settle, hold]);

  useLayoutEffect(() => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    // also for what grows by itself, as a picture that has loaded or a line that was opened
    let told = false;
    const sizes = new ResizeObserver((changed) => {
      // the box itself: a keyboard came or went, and what is on the screen now is the new place. At first it tells of both, and nothing came
      if (told && changed.some(({ target }) => target === box)) hold(); else settle();
      told = true;
    });
    sizes.observe(rows);
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [scroller, content, hold, settle]);

  const toEnd = useCallback((): void => { held.current = null; scroller.current?.scrollTo({ top: 0 }); }, [scroller]);
  // another conversation begins where it was left, or at its end, whatever was read in the one before
  useLayoutEffect(() => {
    const box = scroller.current, place = key === null ? undefined : places.get(key);
    const row = place && Array.from(content.current?.children ?? []).find((one) => (one as HTMLElement).dataset["id"] === place.row);
    if (!box || !row) return toEnd();
    const top = topOf(box) + place.below;
    box.scrollTop += topOf(row) - top;
    held.current = { row, top, at: box.scrollTop, last: lastOf(box) };
    setAtEnd(false);
  }, [scroller, content, key, toEnd, setAtEnd]);
  return { atEnd, onScroll, toEnd, settle };
}

/** Where a row stands in the window, also while its pane is on its way there. */
const topOf = (row: Element): number => row.getBoundingClientRect().top - offBy(row);

/** How far back the box can be scrolled now. */
const lastOf = (box: HTMLElement): number => box.clientHeight - box.scrollHeight;

/** The first of `rows` that reaches below `top`: they stand in order, so half of them is ruled out at each look. */
function firstBelow(rows: HTMLCollection, top: number): Element | undefined {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.getBoundingClientRect().bottom > top) high = middle; else low = middle + 1;
  }
  return rows[low];
}

/** Back to the beginning of what was folded, where that has gone out above: once the chat has put its rows where they were. */
export function upTo(folded: HTMLElement): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const box = folded.closest(".scroller");
    if (box && folded.getBoundingClientRect().top < box.getBoundingClientRect().top) folded.scrollIntoView({ block: "start" });
  }));
}
