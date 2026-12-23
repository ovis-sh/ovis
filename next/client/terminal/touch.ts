import { type Cell, createTouchFling, createTouchWheelPacer, createVelocityTracker, edgeScrollDelta, extendTouchRange, finalStep, type Range, type TerminalView, wheelSteps } from "../../../packages/terminal/index.ts";
import { SIZES } from "./settings.ts";

/** A finger that moved less has not moved yet; one held so long marks. */
const SLOP_PX = 8, HOLD_MS = 450;
/** A glide by steps ends before they come one by one. */
const STEP_MS = 90;

export interface TouchDoes {
  size: () => number;
  /** two fingers make the letters larger or smaller; `done` when they are lifted */
  resize: (size: number, done: boolean) => void;
  /** a finger marks, or has let go of what is marked */
  marks: (active: boolean) => void;
  tapped: () => void;
}

/**
 * Fingers on a terminal: a swipe moves the old lines and what does not fit, one held marks words, two change the size.
 * None of them raises the keyboard; a tap is left to the browser, which makes a click of it.
 */
export function attachTouch(box: HTMLElement, view: TerminalView, does: TouchDoes) {
  const speed = createVelocityTracker(), fling = createTouchFling(), pacer = createTouchWheelPacer();
  let stroke: { x: number; y: number; at: { clientX: number; clientY: number }; way: "none" | "down" | "across" | "mark" | "native"; hold: ReturnType<typeof setTimeout> | undefined; caught: boolean } | null = null;
  let pinch: { apart: number; size: number; now: number } | null = null;
  /** what a swipe is ahead of the last step of the wheel */
  let rest = 0;
  let marked: Range | null = null;
  let mark: { anchor: Range | Cell; at: { clientX: number; clientY: number }; frame: number } | null = null;

  /** Moves what is under the finger by so many pixels, down when positive; false when nothing can. */
  const move = (down: number, at: { clientX: number; clientY: number }): boolean => {
    if (view.pan(0, -down)) return true;
    if (view.swipes === "here") return view.scroll(-down);
    if (view.swipes !== "wheel") return false;
    const turned = wheelSteps(rest - down, view.wheelStep);
    rest = turned.rest;
    pacer.push(turned.steps, { emit: (step) => view.wheel(step, at), allowed: () => view.swipes === "wheel" });
    return true;
  };

  // ── Marking ──
  const follow = (): void => {
    if (!mark) return;
    const { clientY } = mark.at, edges = box.getBoundingClientRect(), row = view.wheelStep / 3;
    const beyond = edgeScrollDelta(clientY, edges, row);
    if (beyond) {
      if (!view.pan(0, beyond) && view.swipes === "browser") view.scroll(beyond);
      mark.frame = requestAnimationFrame(follow);
    } else mark.frame = 0;
    view.mark(marked = extendTouchRange(mark.anchor, view.cellAt(mark.at)));
  };
  const begin = (anchor: Range | Cell, at: { clientX: number; clientY: number }): void => {
    fling.cancel();
    mark = { anchor, at, frame: 0 };
    does.marks(true);
    follow();
  };
  const letGo = (): void => {
    if (!mark) return;
    cancelAnimationFrame(mark.frame);
    mark = null;
    does.marks(false);
  };

  const end = (): void => {
    clearTimeout(stroke?.hold);
    stroke = null;
    letGo();
    if (pinch) does.resize(pinch.now, true);
    pinch = null;
  };
  const distance = ([a, b]: TouchList | readonly Touch[]): number => Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY);

  const start = (event: TouchEvent): void => {
    const [touch] = event.touches, target = event.target as Element;
    if (!touch || target.closest("button, a")) return;
    // a finger put down stops what glides, and does nothing more
    const caught = fling.active;
    fling.cancel();
    pacer.cancel();
    if (event.touches.length === 2) {
      end();
      pinch = { apart: distance(event.touches), size: does.size(), now: does.size() };
      event.preventDefault();
      return;
    }
    if (event.touches.length > 2 || pinch) return;
    const { clientX, clientY } = touch, at = { clientX, clientY };
    speed.reset();
    speed.add(event.timeStamp, 0);
    stroke = { x: clientX, y: clientY, at, way: "none", caught, hold: undefined };
    rest = 0;
    const side = target.closest<HTMLElement>("[data-mark]")?.dataset["mark"];
    if (side) {
      // the other end stays, wherever this one goes
      event.preventDefault();
      stroke.way = "mark";
      if (marked) begin(side === "start" ? marked.end : marked.start, at);
      return;
    }
    // folded lines are plain text, which the browser marks by itself
    if (target.closest(".terminal-fold")) return;
    stroke.hold = setTimeout(() => {
      if (!stroke) return;
      stroke.way = "mark";
      navigator.vibrate?.(8);
      begin(view.word(view.cellAt(at)), at);
    }, HOLD_MS);
  };

  const moved = (event: TouchEvent): void => {
    if (pinch) {
      event.preventDefault();
      if (event.touches.length !== 2) return;
      const size = Math.min(SIZES.most, Math.max(SIZES.least, Math.round(pinch.size * distance(event.touches) / pinch.apart)));
      if (size !== pinch.now) does.resize(pinch.now = size, false);
      return;
    }
    const [touch] = event.touches;
    if (!stroke || !touch) return;
    const { clientX, clientY } = touch, across = clientX - stroke.x, down = clientY - stroke.y;
    if (stroke.way === "none") {
      if (Math.hypot(across, down) < SLOP_PX) return;
      clearTimeout(stroke.hold);
      const upright = Math.abs(down) >= Math.abs(across), table = (event.target as Element).closest(".terminal-fold-table");
      // what the browser scrolls by itself it also throws; a text it marks is its own too
      stroke.way = (upright ? view.swipes === "browser" : table) || !document.getSelection()?.isCollapsed ? "native" : upright ? "down" : "across";
    }
    if (stroke.way === "native") return;
    if (event.cancelable) event.preventDefault();
    const at = { clientX, clientY }, before = stroke.at;
    stroke.at = at;
    if (stroke.way === "mark") {
      if (mark) { mark.at = at; if (!mark.frame) follow(); }
      return;
    }
    if (stroke.way === "across") { view.pan(before.clientX - clientX, 0); return; }
    speed.add(event.timeStamp, down);
    move(clientY - before.clientY, at);
  };

  const lifted = (event: TouchEvent): void => {
    if (event.touches.length > 0 && !pinch) return;
    const was = stroke, now = event.timeStamp;
    // only a tap becomes a click: not the end of a swipe, of a mark, of a pinch, nor what stopped a glide
    if (event.cancelable && (pinch || (was && (was.way === "down" || was.way === "across" || was.way === "mark" || was.caught)))) event.preventDefault();
    else if (was?.way === "none" && event.type === "touchend") does.tapped();
    const glide = was?.way === "down" && event.type === "touchend" ? speed.release(now) : 0;
    end();
    if (!was || was.way !== "down") return;
    if (glide) { fling.start(glide, (pixels) => move(pixels, was.at), () => {}, view.swipes === "wheel" ? view.wheelStep / STEP_MS : undefined); return; }
    const last = finalStep(rest, view.wheelStep);
    if (last && view.swipes === "wheel") view.wheel(last, was.at);
  };

  const listeners = [["touchstart", start], ["touchmove", moved], ["touchend", lifted], ["touchcancel", lifted]] as const;
  for (const [type, listener] of listeners) box.addEventListener(type, listener, { passive: false });
  return {
    /** Nothing glides on. */
    stop: (): void => { fling.cancel(); pacer.cancel(); },
    detach: (): void => {
      end();
      fling.dispose();
      pacer.dispose();
      for (const [type, listener] of listeners) box.removeEventListener(type, listener);
    },
  };
}
