import { APP } from "./way.ts";

/** So near to the left side of a screen a finger may mean the browser's own way back. */
const EDGE = 30;
/** So far a finger goes before it is a stroke, and so far before the list comes out. */
const SLOP = 10, OUT = 24;
/** A finger that rested so long before it went marks something, or has a menu. */
const RESTS_MS = 400;
/** So fast it throws the list, in pixels for each ms, by what it did in the last of these ms. */
const THROWS = 0.35, LAST_MS = 100;
/** Safari and the apps of its home screen go back with a finger from the side, and no page can keep them from it. */
const GOES_BACK = "ongesturestart" in window && !APP;

/** Whether a stroke from there is for something else: what lies over the screen, a field, a line that is moved, or what was scrolled sideways and goes back with it. A terminal takes every finger, and has no use for this one. */
function isTaken(from: Element, x: number): boolean {
  if ((x < EDGE && GOES_BACK) || from.closest("input, textarea, select, [contenteditable], [role=separator], [role=dialog], [role=alertdialog]") || !from.closest("#root")) return true;
  for (let at: Element | null = from; at; at = at.parentElement) if ((at.scrollLeft > 0 && at.scrollWidth > at.clientWidth) || (/^(?:none|pan-x)$/.test(getComputedStyle(at).touchAction) && !at.matches(".pane-terminal"))) return true;
  return false;
}

/** The list and what darkens the screen under it. */
export interface Drawn { list: HTMLElement | null; shade: HTMLElement | null }

/**
 * A finger that goes to the right over a screen draws the list out: it is under the finger until that is lifted, and
 * then goes the way the finger did. `show`: it comes; `done`: it stays, or not.
 */
export function drawsOut(drawn: () => Drawn, show: () => void, done: (stays: boolean) => void): () => void {
  const over = new AbortController();
  let ends = (): void => {};
  document.addEventListener("touchstart", (down) => {
    ends();
    const target = down.target as Element, finger = down.touches[0]!;
    if (down.touches.length > 1 || isTaken(target, finger.clientX)) return;
    const { clientX: from, clientY, identifier } = finger, stroke = new AbortController(), steps = [{ x: from, at: down.timeStamp }];
    let taken = false, out = false, told: Event | undefined;
    const lift = (stays: boolean): void => {
      stroke.abort();
      ends = () => {};
      if (out) done(stays);
    };
    ends = () => lift(false);
    // what the finger is on hears of it to the end, also when it is drawn anew meanwhile and stands in no page
    const hears = (type: string, act: (event: TouchEvent) => void): void => target.addEventListener(type, (event) => act(event as TouchEvent), { capture: true, passive: false, signal: stroke.signal });
    hears("touchmove", (move) => {
      const now = [...move.touches].find((one) => one.identifier === identifier);
      if (!now || move.touches.length > 1) return lift(false);
      const across = now.clientX - from, along = Math.abs(now.clientY - clientY);
      if (!taken) {
        if (Math.hypot(across, along) < SLOP) return;
        // flat from its beginning, but from the side, where nothing else is meant with it. What the browser scrolls already is its own
        if (across < along * (from < EDGE ? 1 : 2) || !move.cancelable || move.timeStamp - down.timeStamp > RESTS_MS || document.getSelection()?.isCollapsed === false) return lift(false);
        taken = true;
        // it is no longer theirs who have begun something with it
        target.dispatchEvent(told = Object.assign(new Event("touchcancel", { bubbles: true }), { touches: [], targetTouches: [], changedTouches: [now] }));
      }
      move.preventDefault();
      move.stopPropagation();
      steps.push({ x: now.clientX, at: move.timeStamp });
      if (!out && across < OUT) return;
      if (!out) { out = true; show(); }
      const { list, shade } = drawn(), by = Math.max(0, across - OUT);
      if (!list || !shade) return;
      list.style.transition = shade.style.transition = "none";
      list.style.transform = `translateX(min(0px, calc(-100% + ${by}px)))`;
      shade.style.opacity = String(Math.min(1, by / (list.offsetWidth || Infinity)));
    });
    hears("touchend", (up) => {
      if (!taken) return lift(false);
      up.preventDefault();
      up.stopPropagation();
      const last = steps.at(-1)!, first = steps.findLast(({ at }) => up.timeStamp - at >= LAST_MS) ?? steps[0]!, speed = (last.x - first.x) / Math.max(1, up.timeStamp - first.at), half = (drawn().list?.offsetWidth || Infinity) / 2;
      lift(speed > THROWS || (speed > -THROWS && last.x - from - OUT > half));
    });
    hears("touchcancel", (event) => { if (event !== told) lift(false); });
  }, { passive: true, capture: true, signal: over.signal });
  // Safari lets nobody keep it from scrolling who listens only once the finger is down (WebKit bug 185656)
  document.addEventListener("touchmove", () => {}, { passive: false, signal: over.signal });
  return () => { over.abort(); ends(); };
}

/** The list goes on from where the finger left it: out, or back to its side until it is `gone`. */
export function letGo({ list, shade }: Drawn, how: "out" | "back" | "gone"): void {
  if (!list || !shade) return;
  list.style.transition = shade.style.transition = "";
  list.style.transform = how === "back" ? "translateX(-100%)" : "";
  shade.style.opacity = how === "back" ? "0" : "";
}
