import { useSyncExternalStore } from "react";
import { KeyboardControlStore } from "../../../packages/terminal/index.ts";

/** Whether the phone's keyboard is up, which it only shows by the room it takes. */
export const keyboard = new KeyboardControlStore();
const OWNER = "terminal";
const LEAST_PX = 120;
const view = window.visualViewport;
const measure = (): void => { if (view && view.scale <= 1.01) keyboard.measure(window.innerHeight - view.height > LEAST_PX); };
view?.addEventListener("resize", measure);
measure();

export const keyboardIsUp = (): boolean => keyboard.view(OWNER).direction === "hide";
export const useKeyboardUp = (): boolean => useSyncExternalStore(keyboard.subscribe, keyboardIsUp);

/** Brings the keyboard for `field`, or puts it away, whichever the button that was pressed says. */
export function toggleKeyboard(field: HTMLElement): void {
  const does = keyboard.press({ refused: false, hideTarget: true, showTarget: true, owner: OWNER });
  // a field that has the focus already brings no keyboard by getting it again
  field.blur();
  if (does === "show") { field.inputMode = ""; field.focus(); }
  else keyboard.settled("hide", document.activeElement === document.body || document.activeElement === null);
}

/** A tap beside a field that has the focus brings its keyboard back on Android. For this one tap the field wants none. */
export function keepKeyboard(): void {
  const field = document.activeElement;
  if (keyboardIsUp() || !(field instanceof HTMLElement) || !field.matches("textarea, input") || field.inputMode === "none") return;
  const before = field.inputMode;
  field.inputMode = "none";
  const over = new AbortController();
  const back = (): void => { over.abort(); setTimeout(() => { field.inputMode = before; }); };
  for (const type of ["click", "pointercancel"]) document.addEventListener(type, back, { signal: over.signal });
}
