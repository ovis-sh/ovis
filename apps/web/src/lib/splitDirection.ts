import type { SplitPaneDirection } from "../../../../packages/protocol/pane-layout.ts";
import { measureChar, type CharSize } from "./ghostty/cellMetrics.ts";
import { TERMINAL_FONT_STACK } from "./fontFamily.ts";

/** the fewest columns each half of a pane split right keeps; under it the split goes down */
export const SPLIT_RIGHT_MIN_COLS = 80;
const DEFAULT_FONT_SIZE = 13;

/**
 * The side a pane of `width` CSS pixels splits to: right only when both halves keep
 * SPLIT_RIGHT_MIN_COLS columns of `cellWidth`, which a terminal cell about twice as tall as it is
 * wide makes a better test than the pane's aspect ratio. Right, as every split was before, when
 * either is unknown.
 */
export function splitDirectionFor(width: number, cellWidth: number): SplitPaneDirection {
  if (!(width > 0) || !(cellWidth > 0)) return "right";
  return Math.floor(width / 2 / cellWidth) >= SPLIT_RIGHT_MIN_COLS ? "right" : "down";
}

/**
 * splitDirectionFor the pane's frame on the canvas (PaneCanvas `data-layout-pane`), at the font its
 * terminal draws in (lib/ghostty/renderer.ts `ghostty-layer`), or the default font where it has none yet.
 * `scope` is the canvas or split-view half to look in: two PCs' halves can show panes with the same id.
 */
export function paneSplitDirection(paneId: string, scope: ParentNode = document, measure: (family: string, size: number) => CharSize | null = measureChar): SplitPaneDirection {
  const frame = [...scope.querySelectorAll<HTMLElement>("[data-layout-pane]")]
    .find((candidate) => candidate.dataset["layoutPane"] === paneId && candidate.getBoundingClientRect().width > 0);
  if (!frame) return "right";
  const layer = frame.querySelector<HTMLElement>(".ghostty-layer");
  const size = Number.parseFloat(layer?.style.fontSize ?? "");
  const char = layer && layer.style.fontFamily && size > 0 ? measure(layer.style.fontFamily, size) : measure(TERMINAL_FONT_STACK, DEFAULT_FONT_SIZE);
  return splitDirectionFor(frame.getBoundingClientRect().width, char?.width ?? 0);
}
