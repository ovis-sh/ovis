import type { Box, GlHost } from "./host.ts";

/** a pane's text layer on the backdrop: its top left, and the part of it that shows (its box cut to its pane and the backdrop) */
export interface PaneAt { readonly x: number; readonly y: number; readonly clip: Box }

const ATTRIBUTES = ["style", "class", "hidden", "data-folded"];

/**
 * Where a pane's text layer lies on the backdrop, in device pixels. Reading a box forces a layout, so it is read only after
 * something may have moved it: the layer resized (a fit), its pane frame was placed or hidden (the grid sets each frame's
 * box and its `is-hidden` class), or its terminal was folded. Each of those also asks for a draw (`moved`).
 */
export class PanePlace {
  private at: PaneAt | null = null;
  private stale = true;
  private readonly sizes: ResizeObserver | null;
  private readonly changes: MutationObserver | null;

  constructor(private readonly layer: HTMLElement, private readonly host: GlHost, moved: () => void) {
    const stale = (): void => { this.stale = true; moved(); };
    this.sizes = typeof ResizeObserver === "function" ? new ResizeObserver(stale) : null;
    this.sizes?.observe(layer);
    this.changes = typeof MutationObserver === "function" ? new MutationObserver(stale) : null;
    for (const element of [layer.closest(".pane-frame"), layer.closest(".pane-terminal")]) {
      if (element) this.changes?.observe(element, { attributes: true, attributeFilter: ATTRIBUTES });
    }
  }

  /** where the layer is now, or null while it shows nothing (hidden, folded, outside the backdrop) */
  read(dpr: number): PaneAt | null {
    if (!this.stale) return this.at;
    this.stale = false;
    const shown = typeof this.layer.checkVisibility === "function" ? this.layer.checkVisibility({ visibilityProperty: true }) : this.layer.isConnected;
    if (!shown) return (this.at = null);
    const backdrop = this.host.backdropBox(), box = this.layer.getBoundingClientRect();
    const frame = this.layer.closest(".pane-frame")?.getBoundingClientRect() ?? box;
    const { width, height } = this.host.size;
    const px = (value: number, origin: number): number => Math.round((value - origin) * dpr);
    const left = Math.max(0, px(Math.max(box.left, frame.left), backdrop.left)), top = Math.max(0, px(Math.max(box.top, frame.top), backdrop.top));
    const right = Math.min(width, px(Math.min(box.right, frame.right), backdrop.left)), bottom = Math.min(height, px(Math.min(box.bottom, frame.bottom), backdrop.top));
    if (right <= left || bottom <= top) return (this.at = null);
    return (this.at = { x: px(box.left, backdrop.left), y: px(box.top, backdrop.top), clip: { x: left, y: top, width: right - left, height: bottom - top } });
  }

  /** read again at the next draw: the backdrop itself was resized */
  invalidate(): void { this.stale = true; }

  dispose(): void {
    this.sizes?.disconnect();
    this.changes?.disconnect();
  }
}
