import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/** So near the end, a reader is at the end and stays there. */
const NEAR = 32;
/** So far below the upper edge stands what somebody looked for. */
const UPPER = 80;
/** What a press opens has come after so long, or it was fetched and opens later. */
const PRESS_MS = 1_500;
/** Later than this somebody reads at the end already. */
const LEFT_MS = 3_000;

/** Where somebody left a chat above its end: the first row on the screen, and how far below the edge it stood. */
const places = new Map<string, { row: string; below: number }>();

/**
 * Keeps what is read where it is, and by `key` where it was, until the page is closed. The chat hangs on its lower end (`flex-direction: column-reverse`), so its newest
 * line is in place without a script, and older ones that come in above move nothing. Only what grows below a reader has
 * to be made up for: the first row on the screen is remembered, and put back where it was.
 */
export function useReading(scroller: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, key: string | null): { atEnd: boolean; onScroll: () => void; toEnd: () => void; /** What was pressed may open, and stays in sight then. */ onPress: (target: Element) => void; /** Brings a row to the reader; false where it is not here. */ toRow: (id: string) => boolean } {
  const [now, setNow] = useState({ key, end: true });
  /** Where it was left holds from the first moment on. */
  const atEnd = now.key === key ? now.end : key === null || !places.has(key);
  const setAtEnd = useCallback((end: boolean): void => setNow((now) => now.key === key && now.end === end ? now : { key, end }), [key]);
  /** The first row on the screen, and where it stood while the box was scrolled to `at`. */
  const held = useRef<{ row: Element; top: number; at: number } | null>(null);

  /** At the end what grows goes up: so far below the edge stood what somebody pressed just now. */
  const pressed = useRef<{ what: Element; below: number; when: number } | null>(null);
  /** The place somebody left whose row is not here yet: the PC may tell of it in a moment. */
  const left = useRef<{ row: string; below: number; when: number } | null>(null);

  const hold = useCallback((): void => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    const end = box.scrollTop > -NEAR;
    left.current = null;
    setAtEnd(end);
    const edge = box.getBoundingClientRect().top, row = end ? undefined : firstBelow(rows.children, edge), top = row?.getBoundingClientRect().top ?? 0;
    held.current = row ? { row, top, at: box.scrollTop } : null;
    const id = row instanceof HTMLElement ? row.dataset["id"] : undefined;
    if (key !== null) if (id) places.set(key, { row: id, below: top - edge }); else places.delete(key);
  }, [scroller, content, key, setAtEnd]);

  const stand = useCallback(({ row: id, below }: { row: string; below: number }): boolean => {
    const box = scroller.current, row = Array.from(content.current?.children ?? []).find((one) => (one as HTMLElement).dataset["id"] === id);
    if (!box || !row) return false;
    // what was open in it when it was left may not be any more
    const at = row.getBoundingClientRect(), top = box.getBoundingClientRect().top + Math.max(below, NEAR - at.height);
    box.scrollTop += at.top - top;
    const end = box.scrollTop > -NEAR;
    // at the beginning of the chat it does not get so far down
    held.current = end ? null : { row, top: row.getBoundingClientRect().top, at: box.scrollTop };
    setAtEnd(end);
    return true;
  }, [scroller, content, setAtEnd]);

  /** Whatever the held row moved beyond what was scrolled, something below it grew or shrank. */
  const settle = useCallback((): void => {
    const box = scroller.current, { row, top, at } = held.current ?? {};
    if (!box) return;
    if (!row) {
      if (left.current && Date.now() - left.current.when < LEFT_MS && stand(left.current)) { left.current = null; return; }
      const { what, below, when } = pressed.current ?? {};
      if (!what?.isConnected || Date.now() - when! > PRESS_MS) return;
      const now = what.getBoundingClientRect().top - box.getBoundingClientRect().top;
      if (now > 0 || now >= below!) return;
      box.scrollTop += now - below!;
      return hold();
    }
    // it became another one, as a stretch of work that goes on further up
    if (!row.isConnected) return hold();
    // rows that turned out lower than they were taken to be can end before the place that was scrolled to: the browser cut that, and nobody scrolled
    const wanted = top! - (box.scrollTop - Math.max(at!, box.clientHeight - box.scrollHeight)), moved = row.getBoundingClientRect().top - wanted;
    if (Math.abs(moved) < 2) return;
    box.scrollTop += moved;
    // the wanted place and not the one it got: WebKit scrolls by whole pixels, and what it drops would add up
    held.current = { row, top: wanted, at: box.scrollTop };
  }, [scroller, hold, stand]);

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

  const toEnd = useCallback((): void => {
    held.current = left.current = null;
    if (key !== null) places.delete(key);
    setAtEnd(true);
    scroller.current?.scrollTo({ top: 0 });
  }, [scroller, key, setAtEnd]);
  // another conversation begins where it was left, or at its end, whatever was read in the one before
  useLayoutEffect(() => {
    const place = key === null ? undefined : places.get(key);
    if (place && stand(place)) return;
    toEnd();
    if (place) left.current = { ...place, when: Date.now() };
  }, [key, stand, toEnd]);
  const toRow = useCallback((row: string): boolean => {
    if (!stand({ row, below: UPPER })) return false;
    if (key !== null && held.current) places.set(key, { row, below: held.current.top - scroller.current!.getBoundingClientRect().top });
    return true;
  }, [scroller, key, stand]);
  const onPress = useCallback((target: Element): void => {
    const box = scroller.current, what = target.closest("[aria-expanded], summary") && target.closest("figure, li, .work, .me, .row");
    if (box && what) pressed.current = { what, below: what.getBoundingClientRect().top - box.getBoundingClientRect().top, when: Date.now() };
  }, [scroller]);
  return { atEnd, onScroll, toEnd, onPress, toRow };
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
