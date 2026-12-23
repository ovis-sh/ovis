import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { safeAreaInsets } from "../lib/safeArea.ts";
import "./TooltipLayer.css";

const HOVER_DELAY_MS = 380;
const WARM_WINDOW_MS = 280;
const GAP_PX = 6;
const EDGE_PX = 8;

// Main sidebar rows, PC headers, and labeled list tabs already render their labels inline;
// keep tooltips for icon buttons and status/metric badges nested inside or beside them.
const SUPPRESSED_TOOLTIP_SELECTOR = [
  ".agent-select",
  ".agent-helpers-toggle",
  ".workspace-select",
  ".workspace-agent-select",
  ".machine-title",
  ".machine-name",
  ".sidebar-lists-option",
].join(", ");

interface TooltipState {
  anchor: HTMLElement;
  text: string;
}

interface TitleTarget extends TooltipState {
  suppressed: boolean;
}

interface StashedTitle {
  element: HTMLElement;
  value: string;
  via: "hover" | "focus";
  suppressed: boolean;
  observer: MutationObserver;
}

function asElement(target: EventTarget | null): Element | null {
  if (target === null || typeof target !== "object" || !("nodeType" in target)) return null;
  const node = target as Node;
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

function isSuppressedTarget(element: HTMLElement): boolean {
  try { return element.matches(SUPPRESSED_TOOLTIP_SELECTOR); } catch { return false; }
}

function findTitleTarget(target: EventTarget | null, stashed: StashedTitle | null): TitleTarget | null {
  for (let el = asElement(target); el !== null; el = el.parentElement) {
    if (!(el instanceof window.HTMLElement) || el.tagName === "IFRAME") continue;
    if (stashed !== null && el === stashed.element) return { anchor: el, text: stashed.value, suppressed: stashed.suppressed };
    const title = el.getAttribute("title");
    if (title !== null && title.trim() !== "") return { anchor: el, text: title, suppressed: isSuppressedTarget(el) };
  }
  return null;
}

function matchesFocusVisible(element: Element): boolean {
  try { return element.matches(":focus-visible"); } catch { return true; }
}

function showTopLayer(el: HTMLElement): void {
  if (typeof el.showPopover !== "function") return;
  try { if (!el.matches(":popover-open")) el.showPopover(); }
  catch { try { el.showPopover(); } catch {} }
}

function hideTopLayer(el: HTMLElement): void {
  if (typeof el.hidePopover !== "function") return;
  try { el.hidePopover(); } catch {}
}

function positionTooltip(anchor: HTMLElement, tip: HTMLElement): void {
  const anchorRect = anchor.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const safe = safeAreaInsets();
  const minX = safe.left + EDGE_PX;
  const maxX = window.innerWidth - safe.right - EDGE_PX;
  const minY = safe.top + EDGE_PX;
  const maxY = window.innerHeight - safe.bottom - EDGE_PX;
  const idealLeft = anchorRect.left + (anchorRect.width - tipRect.width) / 2;
  const left = Math.round(Math.max(minX, Math.min(idealLeft, maxX - tipRect.width)));
  const below = anchorRect.bottom + GAP_PX;
  const above = anchorRect.top - GAP_PX - tipRect.height;
  const roomBelow = maxY - below;
  const roomAbove = anchorRect.top - GAP_PX - minY;
  const placeAbove = below + tipRect.height > maxY && (above >= minY || roomAbove > roomBelow);
  const top = Math.round(placeAbove ? Math.max(minY, above) : Math.min(below, Math.max(minY, maxY - tipRect.height)));
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

export function TooltipLayer() {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef<() => void>(() => {});

  useEffect(() => {
    let stashed: StashedTitle | null = null;
    let shownAnchor: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastHiddenAt = -Infinity;
    let recentPointer = false;

    const clearTimer = (): void => {
      if (timer !== null) { clearTimeout(timer); timer = null; }
    };

    const release = (restore: boolean): void => {
      if (stashed === null) return;
      const current = stashed;
      stashed = null;
      current.observer.disconnect();
      if (restore && current.element.isConnected) current.element.setAttribute("title", current.value);
    };

    const hide = (recordWarm: boolean, restore = true): void => {
      clearTimer();
      if (recordWarm && shownAnchor !== null) lastHiddenAt = Date.now();
      shownAnchor = null;
      release(restore);
      setTooltip(null);
    };
    dismissRef.current = () => hide(false);

    const showNow = (anchor: HTMLElement, text: string): void => {
      clearTimer();
      shownAnchor = anchor;
      setTooltip((prev) => prev && prev.anchor === anchor && prev.text === text ? prev : { anchor, text });
    };

    const stash = (anchor: HTMLElement, value: string, via: "hover" | "focus", suppressed = false): void => {
      if (stashed?.element === anchor) { stashed.via = via; stashed.suppressed = suppressed; return; }
      release(true);
      // Set title="" (not removeAttribute) so both the element's and any ancestor's native bubble
      // are suppressed (HTML §3.2.6.1), and React's removeAttribute("title") still queues a mutation.
      anchor.setAttribute("title", "");
      const observer = new window.MutationObserver(() => {
        if (stashed === null || stashed.element !== anchor) return;
        const next = anchor.getAttribute("title");
        if (next === null || next.trim() === "") { hide(false, false); return; }
        stashed.value = next;
        anchor.setAttribute("title", "");
        observer.takeRecords();
        if (shownAnchor === anchor) setTooltip({ anchor, text: next });
      });
      observer.observe(anchor, { attributes: true, attributeFilter: ["title"] });
      stashed = { element: anchor, value, via, suppressed, observer };
    };

    const onPointerOver = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      const target = findTitleTarget(event.target, stashed);
      if (target === null) { if (stashed !== null && (stashed.via === "hover" || !stashed.element.isConnected)) hide(true); return; }
      if (stashed?.element === target.anchor) return;
      if (target.suppressed) {
        if (shownAnchor !== null) { lastHiddenAt = Date.now(); shownAnchor = null; }
        clearTimer();
        stash(target.anchor, target.text, "hover", true);
        setTooltip(null);
        return;
      }
      const warm = shownAnchor !== null || Date.now() - lastHiddenAt <= WARM_WINDOW_MS;
      if (shownAnchor !== null) { lastHiddenAt = Date.now(); shownAnchor = null; }
      clearTimer();
      stash(target.anchor, target.text, "hover");
      if (warm) { showNow(target.anchor, target.text); return; }
      setTooltip(null);
      timer = setTimeout(() => {
        timer = null;
        if (stashed?.element === target.anchor && target.anchor.isConnected) showNow(target.anchor, stashed.value);
        else hide(false);
      }, HOVER_DELAY_MS);
    };

    const onPointerOut = (event: PointerEvent): void => {
      if (event.pointerType === "touch" || stashed === null) return;
      const leaving = asElement(event.target);
      if (leaving === null || !stashed.element.contains(leaving)) return;
      if (findTitleTarget(event.relatedTarget, stashed)?.anchor === stashed.element) return;
      hide(true);
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      if (stashed !== null && stashed.via === "hover" && stashed.element.isConnected) return;
      onPointerOver(event);
    };

    const dismissHoverKeepStashed = (): void => {
      clearTimer();
      shownAnchor = null;
      if (stashed !== null) stashed.suppressed = true;
      setTooltip(null);
    };

    const onPointerDown = (): void => {
      recentPointer = true;
      if (stashed === null && shownAnchor === null) return;
      if (stashed?.via === "hover") { dismissHoverKeepStashed(); return; }
      hide(false);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      recentPointer = false;
      if (event.key !== "Escape") return;
      if (stashed === null && shownAnchor === null) return;
      if (stashed?.via === "hover") { dismissHoverKeepStashed(); return; }
      hide(false);
    };

    const onFocusIn = (event: FocusEvent): void => {
      if (recentPointer) return;
      const target = findTitleTarget(event.target, stashed);
      if (target === null || !matchesFocusVisible(asElement(event.target) ?? target.anchor)) return;
      if (target.suppressed) {
        if (stashed?.element !== target.anchor && (stashed !== null || shownAnchor !== null)) hide(false);
        return;
      }
      stash(target.anchor, target.text, "focus");
      showNow(target.anchor, stashed?.value ?? target.text);
    };

    const onFocusOut = (event: FocusEvent): void => {
      if (stashed === null || stashed.suppressed) return;
      const leaving = asElement(event.target);
      if (leaving === null || !stashed.element.contains(leaving)) return;
      const entering = asElement(event.relatedTarget);
      if (entering !== null && stashed.element.contains(entering)) return;
      hide(false);
    };

    const onScroll = (event: Event): void => {
      if (stashed === null && shownAnchor === null) return;
      const anchor = shownAnchor ?? stashed?.element ?? null;
      const scroller = event.target === document || event.target === window
        ? document.documentElement
        : asElement(event.target);
      if (anchor !== null && anchor.isConnected && scroller !== null && !scroller.contains(anchor)) return;
      hide(false);
    };

    const onDismiss = (): void => { if (stashed !== null || shownAnchor !== null) hide(false); };

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onDismiss);

    return () => {
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onDismiss);
      clearTimer();
      shownAnchor = null;
      release(true);
    };
  }, []);

  const open = tooltip !== null;
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!open || tip === null) return;
    showTopLayer(tip);
    return () => hideTopLayer(tip);
  }, [open]);

  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (tooltip === null || tip === null) return;
    const place = (): void => {
      if (!tooltip.anchor.isConnected) { dismissRef.current(); return; }
      positionTooltip(tooltip.anchor, tip);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [tooltip]);

  if (tooltip === null) return null;
  return <div ref={tipRef} className="floating-card tooltip-layer" role="tooltip" popover="manual">{tooltip.text}</div>;
}
