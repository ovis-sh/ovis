/*
 * Putting a phone's soft keyboard away to read the chat. iOS gives a textarea's keyboard
 * no dismiss key, so the chat offers two ways, as messaging apps do: a tap on the
 * transcript and a drag down on it. Each only blurs the field: the draft stays in the
 * composer.
 */

export const DISMISS_DRAG_PX = 32;

export function keyboardUp(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-keyboard");
}

const keyboardListeners = new Set<() => void>();

/**
 * Subscribe to soft-keyboard visibility transitions published by viewport.ts
 * (including late Android `ovis-native-ime` signals arriving after the last
 * ResizeObserver callback). Listeners run synchronously after `data-keyboard`
 * and `--app-height` are updated, regardless of module import or mount order.
 */
export function onKeyboardChange(listener: () => void): () => void {
  keyboardListeners.add(listener);
  return () => {
    keyboardListeners.delete(listener);
  };
}

export function notifyKeyboardChange(): void {
  for (const listener of [...keyboardListeners]) listener();
}

export function keyboardViewportReference(
  height: number,
  large: number,
  layout: number,
  remembered: { large: number; height: number } | undefined,
  keyboardActive: boolean,
): number {
  // Chrome resizes-content can shrink 100lvh along with the keyboard. With a
  // typing field (or a keyboard already up), a visual viewport filling the
  // shortened layout is not evidence that the unobstructed window resized.
  const resizedWindow = remembered && large < remembered.large && height <= large && large - height <= large * 0.2
    && (!keyboardActive || height < layout);
  return Math.max(large, resizedWindow ? 0 : remembered?.height ?? 0, layout);
}

/**
 * Whether the soft keyboard is open. When the Android native shell reports
 * WindowInsetsCompat.Type.ime() directly (`nativeIme !== null`: 0 for closed or
 * split-screen without an IME, > 0 for a docked IME), that independent signal
 * decides visibility without guessing from fractional-DPR viewport rounding;
 * outside the native shell, browser geometry decides as before.
 */
export function keyboardVisible(params: {
  nativeIme: number | null;
  keyboardActive: boolean;
  virtualKeyboardHeight: number;
  viewport: { width: number; height: number } | null;
  clientWidth: number;
  reference: number;
}): boolean {
  if (params.nativeIme !== null) return params.nativeIme > 0;
  return params.keyboardActive && (
    params.virtualKeyboardHeight > 0
    // A pinch zoom narrows the visual viewport and is not a keyboard. Safari's per-site page zoom
    // (Settings -> Apps -> Safari -> Page Zoom, kept by the home-screen app) also reports as a scale
    // below 1 while the visual viewport stays as wide as the layout, so the width tells them apart.
    || (params.viewport !== null
      && Math.abs(params.viewport.width - params.clientWidth) < 2
      && params.reference - params.viewport.height > params.reference * 0.2)
  );
}

/**
 * Shell height to publish while the soft keyboard is visible.
 * Normally matches `visualViewport.height`, which shrinks above the keyboard on iOS Safari and
 * tracks `window.innerHeight` under `resizes-content`. On older Android Capacitor APKs (WebView >= 139
 * without native IME inset stripping, where `nativeIme === null`), DecorView padding already shrinks
 * `window.innerHeight` above the keyboard while Chromium shrinks `visualViewport.height` a second time
 * by the IME height; using `layout` avoids double-shrinking and wobbling during the IME animation.
 */
export function keyboardAppHeight(params: {
  nativeIme: number | null;
  viewport: { width: number; height: number };
  clientWidth: number;
  layout: number;
  reference: number;
}): number {
  const unzoomed = Math.abs(params.viewport.width - params.clientWidth) < 2;
  const layoutShrank = params.reference - params.layout > params.reference * 0.2;
  if (params.nativeIme === null && unzoomed && layoutShrank && params.viewport.height < params.layout - 2) {
    return params.layout;
  }
  return params.viewport.height;
}

/**
 * Whether the soft keyboard holds the terminal's grid: the keyboard takes the bottom of the screen,
 * not the pane, so a fit to what is left above it would size the shared pty to that strip and
 * reflow every other viewer of the pane twice per keyboard (#1045).
 */
export function keyboardHoldsGrid(keyboard: boolean, width: number, fittedWidth: number | null): boolean {
  return keyboard && (fittedWidth === null || width === fittedWidth);
}

/**
 * The fields a focused element may have the soft keyboard for, as lib/viewport.ts's measurement
 * reads them (syncKeyboard), and the keyboard control needs the same words: a blur that leaves no
 * such field focused anywhere is the keyboard going, where a blind measurement (a zoomed page, a
 * floating keyboard) is not. xterm's automatically focused helper only counts in direct typing.
 */
export function keyboardTypingField(element: Element | null): boolean {
  return (element instanceof HTMLTextAreaElement && (!element.classList.contains("xterm-helper-textarea") || element.closest("[data-direct-typing]") !== null))
    || (element instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(element.type))
    || (element instanceof HTMLElement && element.isContentEditable);
}

let nativeKeyboardDismiss: (() => boolean) | null = null;

/** Registers a native shell dismiss handler (returns true if it took ownership of hiding the IME). */
export function setNativeKeyboardDismiss(handler: (() => boolean) | null): void {
  nativeKeyboardDismiss = handler;
}

function dismissKeyboard(): void {
  if (nativeKeyboardDismiss?.()) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
}

export function dragDismisses(dx: number, dy: number): boolean {
  return dy >= DISMISS_DRAG_PX && dy > Math.abs(dx);
}

export function tapDismisses(target: EventTarget | null, selection: string): boolean {
  if (selection.length > 0) return false;
  const element = target as Element | null;
  if (element === null || typeof element.closest !== "function") return true;
  return element.closest("a, button, input, textarea, select, summary, label, [role='button'], [contenteditable='true']") === null;
}

export function scrolledDown(target: unknown, node: { scrollTop: number }): boolean {
  for (let at = target as { scrollTop?: number; parentElement?: unknown } | null; at != null; at = at.parentElement as typeof at) {
    if ((at.scrollTop ?? 0) > 0) return true;
    if (at === node) return false;
  }
  return node.scrollTop > 0;
}

export function keyboardDismissible(): boolean {
  if (keyboardUp()) return true;
  const coarse = typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
  return coarse && typeof document !== "undefined" && keyboardTypingField(document.activeElement);
}

const FOCUS_FIELD_SELECTOR = "input, textarea, select, label, [contenteditable='true']";

export function dismissKeyboardOn(node: HTMLElement, { atTopOnly = false }: { atTopOnly?: boolean } = {}): () => void {
  let start: { x: number; y: number } | null = null;
  let lastTouchAt = 0;
  const onTouchStart = (event: TouchEvent): void => {
    const touch = event.touches[0];
    if (event.touches.length === 1) lastTouchAt = Date.now();
    if (atTopOnly && scrolledDown(event.target, node)) { start = null; return; }
    // On Android native IME overlay, scrolling the transcript keeps the keyboard open so scroll
    // momentum never collides with native close preparation; tap or Back still dismisses cleanly.
    if (nativeKeyboardDismiss !== null && document.documentElement.hasAttribute("data-ime-overlay")) {
      start = null;
      return;
    }
    // a drag that starts on a text selection moves its handles; it is not a request to read
    const selecting = (window.getSelection()?.toString() ?? "").length > 0;
    const onField = (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable='true']") != null;
    start = event.touches.length === 1 && touch && keyboardDismissible() && !selecting && !onField ? { x: touch.clientX, y: touch.clientY } : null;
  };
  const onTouchMove = (event: TouchEvent): void => {
    const touch = event.touches[0];
    if (start === null || !touch) return;
    // a long press that began a selection mid-stroke drags its handles, not the transcript
    if ((window.getSelection()?.toString() ?? "").length > 0) { start = null; return; }
    if (dragDismisses(touch.clientX - start.x, touch.clientY - start.y)) {
      start = null;
      dismissKeyboard();
    }
  };
  const onMouseDown = (event: MouseEvent): void => {
    // On Android WebView native overlay, tapping inside the transcript fires a synthesized
    // mousedown that blurs the composer before click runs. Prevent that focus steal for both
    // plain transcript taps (so click runs native prepareHide) and non-field buttons/toggles
    // (so tapping a chat control runs without triggering an unprepared keyboard close).
    const selection = window.getSelection()?.toString() ?? "";
    const target = event.target as Element | null;
    const onField = target !== null && typeof target.closest === "function" && target.closest(FOCUS_FIELD_SELECTOR) !== null;
    if (
      nativeKeyboardDismiss !== null
      && document.documentElement.hasAttribute("data-ime-overlay")
      && Date.now() - lastTouchAt < 800
      && keyboardUp()
      && selection.length === 0
      && !onField
    ) {
      event.preventDefault();
    }
  };
  const onClick = (event: MouseEvent): void => {
    if (keyboardDismissible() && tapDismisses(event.target, window.getSelection()?.toString() ?? "")) dismissKeyboard();
  };
  node.addEventListener("touchstart", onTouchStart, { passive: true });
  node.addEventListener("touchmove", onTouchMove, { passive: true });
  node.addEventListener("mousedown", onMouseDown);
  node.addEventListener("click", onClick);
  return () => {
    node.removeEventListener("touchstart", onTouchStart);
    node.removeEventListener("touchmove", onTouchMove);
    node.removeEventListener("mousedown", onMouseDown);
    node.removeEventListener("click", onClick);
  };
}
