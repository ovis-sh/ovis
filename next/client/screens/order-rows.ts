import { RESTS, type Rests } from "../asked.tsx";
import { goes, type There } from "./draw.ts";
import { type Lifted, lift } from "./lift.ts";

/** So far a mouse goes before a press draws the row, and a finger that has lifted it. */
const SLOP = 6, FINGER_SLOP = 8;

const ROWS = "[data-menu^='workspace:']";
/** The line of the list that a row of a workspace is in, with its worktrees, and by what it is known: its `data-menu`. */
const lineOf = (within: Element): HTMLElement | null => within.closest(ROWS)?.closest("li") ?? null;
const keyOf = (line: Element): string => line.querySelector<HTMLElement>(ROWS)?.dataset["menu"] ?? "";

/**
 * The workspaces in `list` are drawn to another place with a mouse or a finger that has rested there, or go there with Alt and an arrow: `peers` names those
 * among which one goes, and `put` places it before another, or behind them all, and says when that is over.
 */
export function ordersRows(list: HTMLElement, peers: (key: string) => readonly string[], put: (key: string, before: string | null) => Promise<unknown>): () => void {
  const stop = new AbortController(), { signal } = stop;
  const among = (line: HTMLElement) => (): { peers: HTMLElement[]; last: HTMLElement | undefined } => {
    // a worktree that is folded away has no line
    const lines = [...line.parentElement?.children ?? []] as HTMLElement[], keys = peers(keyOf(line)), all = keys.flatMap((key) => lines.find((one) => keyOf(one) === key) ?? []);
    return { peers: all, last: all.at(-1) };
  };
  const place = (line: HTMLElement, { before }: There): Promise<unknown> => put(keyOf(line), before ? keyOf(before) : null);

  list.addEventListener("keydown", (event) => {
    const { key, altKey, shiftKey, ctrlKey, metaKey } = event, by = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0, line = lineOf(event.target as Element);
    if (!line || !by || !altKey || shiftKey || ctrlKey || metaKey) return;
    const { peers: all, last } = among(line)(), there = goes(line, all, last, all.indexOf(line) + (by > 0 ? 2 : -1));
    if (all.length < 2) return;
    event.preventDefault();
    if (!there || event.repeat) return;
    void place(line, there);
    // it has the keys still, and goes on where it stands now
    requestAnimationFrame(() => { if (line.contains(document.activeElement)) document.activeElement!.scrollIntoView({ block: "nearest" }); });
  }, { signal });

  let ends = (): void => {};
  const begins = (target: EventTarget | null): { line: HTMLElement; scrolls: HTMLElement } | null => {
    const line = target instanceof Element ? lineOf(target) : null, scrolls = line?.closest<HTMLElement>(".scrolls");
    return line && scrolls && among(line)().peers.length > 1 ? { line, scrolls } : null;
  };
  const lifts = ({ line, scrolls }: { line: HTMLElement; scrolls: HTMLElement }, at: { x: number; y: number }, finger: boolean): Lifted => lift(line, at, { finger, scrolls, peers: among(line), put: (there) => place(line, there) });

  list.addEventListener("pointerdown", (press) => {
    const it = press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey ? null : begins(press.target);
    if (!it) return;
    ends();
    const over = new AbortController(), held = { signal: over.signal, capture: true }, none = (event: Event): void => event.preventDefault();
    let drawn: Lifted | undefined;
    ends = () => { over.abort(); drawn?.back(true); };
    // a browser would draw the link itself, and mark the words
    for (const own of ["dragstart", "selectstart"]) list.addEventListener(own, none, held);
    window.addEventListener("pointermove", ({ clientX: x, clientY: y }) => {
      if (!drawn) {
        if (Math.hypot(x - press.clientX, y - press.clientY) < SLOP) return;
        drawn = lifts(it, { x: press.clientX, y: press.clientY }, false);
        // also over the page of somebody else, in a box beside the pane
        it.scrolls.setPointerCapture(press.pointerId);
        // whatever becomes of it, what is pressed is not opened as well
        const no = (click: Event): void => { click.preventDefault(); click.stopPropagation(); };
        addEventListener("click", no, true);
        for (const up of ["pointerup", "pointercancel"]) addEventListener(up, () => setTimeout(() => removeEventListener("click", no, true)), { once: true, capture: true });
      }
      drawn.move(x, y);
    }, held);
    addEventListener("pointerup", () => { over.abort(); drawn?.drop(); }, held);
    // of the window, and not of the field that had the focus
    for (const gone of ["pointercancel", "blur"]) addEventListener(gone, ({ type, target }) => { if (type !== "blur" || target === window) { over.abort(); drawn?.back(); } }, held);
    window.addEventListener("keydown", (event) => { if (drawn && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); over.abort(); drawn.back(); } }, held);
  }, { signal });

  // a finger that rests on a row lifts it: it is drawn from there, or has its menu when it is let go of
  list.addEventListener(RESTS, (event) => {
    const { x, y, menu } = (event as CustomEvent<Rests>).detail, it = begins(event.target);
    if (!it) return;
    event.preventDefault();
    ends();
    const over = new AbortController(), held = { signal: over.signal, capture: true, passive: false }, drawn = lifts(it, { x, y }, true);
    let moved = false;
    ends = () => { over.abort(); drawn.back(true); };
    // what the finger is on hears of it to the end, also when it is drawn anew meanwhile
    const hears = (type: string, act: (event: TouchEvent) => void): void => event.target!.addEventListener(type, (event) => act(event as TouchEvent), held);
    hears("touchmove", (move) => {
      const [now] = move.touches;
      if (!now || move.touches.length > 1) { over.abort(); return drawn.back(); }
      // nothing is scrolled with it
      if (move.cancelable) move.preventDefault();
      if (!moved && Math.hypot(now.clientX - x, now.clientY - y) < FINGER_SLOP) return;
      moved = true;
      drawn.move(now.clientX, now.clientY);
    });
    hears("touchend", () => { over.abort(); if (moved) return drawn.drop(); drawn.back(); menu(); });
    hears("touchcancel", () => { over.abort(); drawn.back(); });
  }, { signal });
  // Safari lets nobody keep it from scrolling who listens only once the finger is down (WebKit bug 185656)
  list.addEventListener("touchmove", () => {}, { passive: false, signal });
  return () => { stop.abort(); ends(); };
}
