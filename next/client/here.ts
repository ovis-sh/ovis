import { fetch } from "./way.ts";

/** So long after the last touch or key somebody still counts as here, as in the old client; the PC is told again so often. */
const USED_MS = 2 * 60_000, HERE_MS = 30_000;
/** A page that loads is no person: it also does by itself, after an update of its PC or when the browser starts. */
let used = -Infinity, told = -Infinity, timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

/** Whether this is the page in front of whoever sits there, with somebody there or nobody. */
export const inFront = (): boolean => !document.hidden && document.hasFocus();
/** Whether somebody uses this page. */
export const isHere = (): boolean => inFront() && Date.now() - used <= USED_MS;
/** `listener` hears of each touch and key in the page, once it counts. */
export const onUse = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Somebody came here by something outside of the page, as a tap on an alert. What they see is what that leads to, and not what stands here yet. */
export function arrive(): void {
  used = Date.now();
  if (timer === undefined) tell();
}
function use(): void {
  arrive();
  if (inFront()) for (const listener of listeners) listener();
}

function tell(): void {
  timer = undefined;
  if (!isHere()) return;
  const wait = told + HERE_MS - Date.now();
  if (wait <= 0) {
    told = Date.now();
    void fetch("/v1/here", { method: "POST" }).catch(() => {});
  }
  timer = setTimeout(tell, wait > 0 ? wait : HERE_MS);
}

/** Tells the PC while somebody uses this page: alerts wait meanwhile, on every device. */
export function tellHere(): void {
  // who comes back within the time is here still, before any touch
  const back = (): void => { if (timer === undefined) tell(); };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  for (const kind of ["keydown", "pointerdown", "pointermove", "wheel"]) window.addEventListener(kind, (event) => {
    // a page that moves under a pointer that lies still says so too
    if (event instanceof PointerEvent && event.type === "pointermove" && !event.movementX && !event.movementY) return;
    use();
  }, { capture: true, passive: true });
}
