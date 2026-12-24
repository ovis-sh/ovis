import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/** So near the end, a reader is at the end and stays there. */
const NEAR = 32;

/**
 * Keeps what is read where it is. The chat hangs on its lower end (`flex-direction: column-reverse`), so its newest
 * line is in place without a script, and older ones that come in above move nothing. Only what grows below a reader has
 * to be made up for: the first row on the screen is remembered, and put back where it was.
 */
export function useReading(scroller: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>): { atEnd: boolean; onScroll: () => void; toEnd: () => void } {
  const [atEnd, setAtEnd] = useState(true);
  /** The first row on the screen, and where it stood while the box was scrolled to `at`. */
  const held = useRef<{ row: Element; top: number; at: number } | null>(null);

  const hold = useCallback((): void => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    const end = box.scrollTop > -NEAR;
    setAtEnd(end);
    const row = end ? undefined : firstBelow(rows.children, box.getBoundingClientRect().top);
    held.current = row ? { row, top: row.getBoundingClientRect().top, at: box.scrollTop } : null;
  }, [scroller, content]);

  /** Whatever the held row moved beyond what was scrolled, something below it grew or shrank. */
  const settle = useCallback((): void => {
    const box = scroller.current, { row, top, at } = held.current ?? {};
    if (!box || !row) return;
    // it became another one, as a stretch of work that goes on further up
    if (!row.isConnected) return hold();
    const wanted = top! - (box.scrollTop - at!), moved = row.getBoundingClientRect().top - wanted;
    if (Math.abs(moved) < 2) return;
    box.scrollTop += moved;
    // the wanted place and not the one it got: WebKit scrolls by whole pixels, and what it drops would add up
    held.current = { row, top: wanted, at: box.scrollTop };
  }, [scroller, hold]);

  // a scroll can be told before the growth of the same moment is: to hold the row where it is now would lose its place
  const onScroll = useCallback((): void => {
    // told of what `settle` did, and nobody moved anything since
    const at = scroller.current?.scrollTop ?? 0;
    if (at === held.current?.at && at <= -NEAR) return;
    settle();
    hold();
  }, [scroller, settle, hold]);

  useLayoutEffect(() => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    // also for what grows by itself, as a picture that has loaded or a line that was opened
    const sizes = new ResizeObserver((changed) => {
      // the box itself: a keyboard came or went, and what is on the screen now is the new place
      if (changed.some(({ target }) => target === box)) hold(); else settle();
    });
    sizes.observe(rows);
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [scroller, content, hold, settle]);

  const toEnd = useCallback((): void => { held.current = null; scroller.current?.scrollTo({ top: 0 }); }, [scroller]);
  return { atEnd, onScroll, toEnd };
}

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
