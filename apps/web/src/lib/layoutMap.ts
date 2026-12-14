/**
 * Measured on herdr 0.9.3: `pane.resize` moves the pane's own border on the side it names
 * when the pane has a neighbour there, and otherwise the opposite border in that direction.
 * A left-hand pane therefore shrinks on `left`, a right-hand one grows on it, and a pane
 * between two others grows on either; such a pane is narrowed by resizing its neighbour.
 */
import type { PaneDirection, PaneLayoutRect, PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";

export interface LayoutCell {
  paneId: string;
  focused: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

export function layoutCells(layout: PaneLayoutSnapshot): LayoutCell[] {
  const { area } = layout;
  const width = Math.max(1, area.width);
  const height = Math.max(1, area.height);
  return layout.panes
    .map((pane) => ({
      paneId: pane.pane_id,
      focused: pane.focused,
      left: ((pane.rect.x - area.x) / width) * 100,
      top: ((pane.rect.y - area.y) / height) * 100,
      width: (pane.rect.width / width) * 100,
      height: (pane.rect.height / height) * 100,
    }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
}

/** herdr zooms its focused pane. */
export function zoomedPaneId(layout: PaneLayoutSnapshot): string | null {
  return layout.zoomed ? layout.focused_pane_id : null;
}

/** `pane.zoom`'s explicit modes: the UI never sends its `toggle`. */
export type ZoomMode = "on" | "off";

/**
 * Never `toggle`: herdr focuses the pane and then flips the tab's flag, so a toggle on another
 * pane of a zoomed tab would unzoom the tab instead of showing that pane.
 */
export function zoomMode(layout: PaneLayoutSnapshot, paneId: string): ZoomMode {
  return zoomedPaneId(layout) === paneId ? "off" : "on";
}

/** herdr tiles the area in whole cells; a cell of slack covers a split rounded either way. */
const SLACK = 1;
const overlaps = (from: number, length: number, otherFrom: number, otherLength: number): boolean =>
  otherFrom < from + length - SLACK && from < otherFrom + otherLength - SLACK;

function touches(rect: PaneLayoutRect, other: PaneLayoutRect, side: PaneDirection): boolean {
  switch (side) {
    case "right": return Math.abs(other.x - (rect.x + rect.width)) <= SLACK && overlaps(rect.y, rect.height, other.y, other.height);
    case "left": return Math.abs(other.x + other.width - rect.x) <= SLACK && overlaps(rect.y, rect.height, other.y, other.height);
    case "down": return Math.abs(other.y - (rect.y + rect.height)) <= SLACK && overlaps(rect.x, rect.width, other.x, other.width);
    case "up": return Math.abs(other.y + other.height - rect.y) <= SLACK && overlaps(rect.x, rect.width, other.x, other.width);
  }
}

export function neighborPane(layout: PaneLayoutSnapshot, paneId: string, side: PaneDirection): string | null {
  const rect = layout.panes.find((pane) => pane.pane_id === paneId)?.rect;
  if (!rect) return null;
  return layout.panes.find((other) => other.pane_id !== paneId && touches(rect, other.rect, side))?.pane_id ?? null;
}

function remapSpan(start: number, length: number, min: number, oldCut: number, newCut: number, max: number): { start: number; length: number } {
  const end = start + length;
  const eps = 0.5;
  if (start >= min - eps && end <= oldCut + eps) {
    const oldSpan = Math.max(1e-6, oldCut - min);
    const scale = (newCut - min) / oldSpan;
    return { start: min + (start - min) * scale, length: length * scale };
  }
  if (start >= oldCut - eps && end <= max + eps) {
    const oldSpan = Math.max(1e-6, max - oldCut);
    const scale = (max - newCut) / oldSpan;
    return { start: newCut + (start - oldCut) * scale, length: length * scale };
  }
  return { start, length };
}

function insideRect(rect: PaneLayoutRect, outer: PaneLayoutRect): boolean {
  const eps = 0.5;
  return rect.x >= outer.x - eps
    && rect.y >= outer.y - eps
    && rect.x + rect.width <= outer.x + outer.width + eps
    && rect.y + rect.height <= outer.y + outer.height + eps;
}

/**
 * Projects a split divider's live drag ratio onto the layout's pane and nested split rects
 * locally so the UI follows the pointer at frame rate without waiting on host round-trips.
 */
export function previewSplitLayout(layout: PaneLayoutSnapshot, splitId: string, nextRatio: number): PaneLayoutSnapshot {
  const target = layout.splits.find((item) => item.id === splitId);
  if (!target) return layout;
  const ratio = Math.max(0.1, Math.min(0.9, nextRatio));
  if (Math.abs(ratio - target.ratio) < 1e-6) return layout;
  const outer = target.rect;
  const horizontal = target.direction === "right";
  const min = horizontal ? outer.x : outer.y;
  const span = horizontal ? outer.width : outer.height;
  const max = min + span;
  const expectedCut = min + span * target.ratio;
  // hc rounds pane boundaries to whole pixels while retaining the requested ratio: derive the
  // scaling seam from the actual child pane edge nearest expectedCut so both sides keep a flush seam.
  let oldCut = expectedCut;
  let bestDelta = 1.5;
  for (const pane of layout.panes) {
    if (!insideRect(pane.rect, outer)) continue;
    const start = horizontal ? pane.rect.x : pane.rect.y;
    const end = start + (horizontal ? pane.rect.width : pane.rect.height);
    for (const edge of [start, end]) {
      const delta = Math.abs(edge - expectedCut);
      if (edge > min + 0.5 && edge < max - 0.5 && delta < bestDelta) {
        bestDelta = delta;
        oldCut = edge;
      }
    }
  }
  const newCut = min + span * ratio;
  const remapRect = (rect: PaneLayoutRect): PaneLayoutRect => {
    if (!insideRect(rect, outer)) return rect;
    if (horizontal) {
      const next = remapSpan(rect.x, rect.width, min, oldCut, newCut, max);
      return { ...rect, x: next.start, width: next.length };
    }
    const next = remapSpan(rect.y, rect.height, min, oldCut, newCut, max);
    return { ...rect, y: next.start, height: next.length };
  };
  return {
    ...layout,
    panes: layout.panes.map((pane) => ({ ...pane, rect: remapRect(pane.rect) })),
    splits: layout.splits.map((split) => (split.id === splitId
      ? { ...split, ratio }
      : { ...split, rect: remapRect(split.rect) })),
  };
}
