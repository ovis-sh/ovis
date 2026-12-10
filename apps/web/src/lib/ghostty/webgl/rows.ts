import { cellPaint, keepsGlyphColor } from "../cellPaint.ts";
import { isKittyPlaceholder } from "../domRows.ts";
import type { RendererStyle } from "../renderer.ts";
import type { Grid, RowSelection, TextLayer } from "../textLayer.ts";
import { STYLE_BOLD, STYLE_ITALIC, STYLE_STRIKE, STYLE_UNDERLINE_MASK, type GhosttyColors, type GhosttyRun } from "../vt.ts";
import { isColourGlyph, type GlyphAtlas } from "./atlas.ts";
import type { GlFrame, GlHost } from "./host.ts";

type Rgba = readonly [number, number, number, number];
const TRANSPARENT: Rgba = [0, 0, 0, 0];

/** CSS colours to straight RGBA in 0..1, normalised by a 2D context's fillStyle (a string, no pixel read back) */
const colourCache = new Map<string, Rgba>();
let normaliser: OffscreenCanvasRenderingContext2D | null = null;
function rgba(css: string | null): Rgba {
  if (css === null || css === "transparent") return TRANSPARENT;
  const known = colourCache.get(css);
  if (known) return known;
  normaliser ??= new OffscreenCanvas(1, 1).getContext("2d")!;
  normaliser.fillStyle = "#000000";
  normaliser.fillStyle = css;
  const out = String(normaliser.fillStyle);
  let value: Rgba = TRANSPARENT;
  if (out.startsWith("#")) value = [parseInt(out.slice(1, 3), 16) / 255, parseInt(out.slice(3, 5), 16) / 255, parseInt(out.slice(5, 7), 16) / 255, 1];
  else {
    const parts = out.slice(out.indexOf("(") + 1, -1).split(",").map((part) => Number.parseFloat(part));
    value = [parts[0]! / 255, parts[1]! / 255, parts[2]! / 255, parts[3] ?? 1];
  }
  if (colourCache.size > 4096) colourCache.clear();
  colourCache.set(css, value);
  return value;
}

/**
 * a row's plain text at its columns, for the mirror a screen reader and a script read: a gap between runs is spaces by
 * columns (a wide cell takes two), and a Kitty placeholder is a blank, as the DOM rows show it
 */
function rowText(runs: readonly GhosttyRun[]): string {
  let text = "";
  let column = 0;
  for (const run of runs) {
    if (column < run.x) { text += " ".repeat(run.x - column); column = run.x; }
    for (const cell of run.cells) {
      text += isKittyPlaceholder(cell.text) ? " " : cell.text || " ";
      column += cell.wide ? 2 : 1;
    }
  }
  return text;
}

interface Encoded { readonly under: number[]; readonly glyphs: number[]; readonly over: number[] }
interface Cached extends Encoded { readonly runs: readonly GhosttyRun[]; readonly sel: string; readonly atlas: GlyphAtlas; readonly epoch: number; readonly top: number }

/**
 * The WebGL2 text layer: one see-through canvas per pane, drawn through the page's host, under it a mirror of the rows
 * as plain text (transparent) so screen readers and scripts that read row text keep working. The canvas has one row
 * more on top, where the row over the first is drawn while the view sits between rows.
 */
export function createGlRows(text: HTMLElement, host: GlHost, currentStyle: () => RendererStyle, palette: () => GhosttyColors): TextLayer {
  text.classList.add("is-mirror");
  const canvas = document.createElement("canvas");
  canvas.className = "ghostty-canvas";
  canvas.setAttribute("aria-hidden", "true");
  const target = canvas.getContext("bitmaprenderer")!;
  let grid: Grid = { cols: 0, rows: 0, cellW: 0, cellH: 0 };
  let mirror: HTMLSpanElement[] = [];
  const rowRuns: (readonly GhosttyRun[] | undefined)[] = [];
  const cache: (Cached | undefined)[] = [];
  let edgeRuns: readonly GhosttyRun[] | null = null;
  let showEdge = false;
  let lastSelection: RowSelection = () => null;
  const selKey = (y: number): string => { const s = lastSelection(y); return s === null ? "" : `${s[0]},${s[1]}`; };

  const rebuildMirror = (): void => {
    text.textContent = "";
    text.append(canvas);
    mirror = [];
    for (let y = 0; y < grid.rows; y++) {
      const row = document.createElement("div");
      row.className = "ghostty-row";
      const span = document.createElement("span");
      span.textContent = rowRuns[y] ? rowText(rowRuns[y]!) : "";
      row.append(span);
      text.append(row);
      mirror.push(span);
    }
  };

  const encode = (runs: readonly GhosttyRun[], selected: readonly [number, number] | null, top: number, height: number, atlas: GlyphAtlas, dpr: number, baseline: number): Encoded => {
    const out: Encoded = { under: [], glyphs: [], over: [] };
    const style = currentStyle();
    const colors = palette();
    const left = (x: number): number => Math.round(x * grid.cellW * dpr);
    const line = Math.max(1, Math.round(dpr));
    for (const run of runs) {
      let x = run.x;
      for (const cell of run.cells) {
        const cells = cell.wide ? 2 : 1;
        // a wide cell is selected by its first column alone, as a copy takes it
        const inside = selected !== null && x >= selected[0] && x < selected[1];
        const placeholder = isKittyPlaceholder(cell.text);
        const paint = cellPaint(run, inside, style, colors);
        const x0 = left(x), x1 = left(x + cells);
        if (paint.background) out.under.push(x0, top, x1 - x0, height, ...rgba(paint.background));
        const ink = rgba(paint.fgAdjusted && keepsGlyphColor(cell.text) ? paint.ink(paint.original) : paint.ink(paint.foreground) ?? colors.foreground);
        if (!placeholder && cell.text.trim() !== "") {
          const slot = atlas.glyph(cell.text, (run.flags & STYLE_BOLD) !== 0, (run.flags & STYLE_ITALIC) !== 0, cells);
          // the slot is the font's own box: drawn at the cell's left edge on the row's baseline, never stretched
          // and clipped to its cells, as the DOM rows clip it: ink past the cell's rounded edge would cross into the next
          if (slot) {
            const w = Math.min(slot.w, x1 - x0);
            out.glyphs.push(x0, top + baseline - atlas.baselinePx, w, slot.h, slot.x, slot.y, w, slot.h, ...ink, isColourGlyph(cell.text) ? 1 : 0);
          }
        }
        if (!placeholder && run.flags & STYLE_UNDERLINE_MASK) out.over.push(x0, top + Math.min(height - line, baseline + line), x1 - x0, line, ...ink);
        if (!placeholder && run.flags & STYLE_STRIKE) out.over.push(x0, top + Math.round(height / 2), x1 - x0, line, ...ink);
        x += cells;
      }
    }
    return out;
  };

  const render = (): void => {
    const atlas = host.atlas;
    if (!atlas || grid.cols === 0 || grid.rows === 0) return;
    const dpr = typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
    const style = currentStyle();
    atlas.use({ family: style.fontFamily, size: style.fontSize * dpr });
    // a frame samples one generation of the atlas: one that filled while this frame encoded is encoded again from an
    // empty atlas, and one that fills an empty atlas cannot be drawn this way
    for (let attempt = 0; attempt < 2; attempt++) {
      const epoch = atlas.epoch;
      const frame = encodeFrame(atlas, dpr);
      if (atlas.epoch === epoch) {
        host.present(target, frame);
        return;
      }
      // rows encoded across the reset hold slots of both generations: none of them is kept, and the retry starts empty
      cache.length = 0;
      atlas.clear();
    }
    host.giveUp();
  };

  const encodeFrame = (atlas: GlyphAtlas, dpr: number): GlFrame => {
    const width = Math.round(grid.cols * grid.cellW * dpr), height = Math.round((grid.rows + 1) * grid.cellH * dpr);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const rowTop = (y: number): number => Math.round((y + 1) * grid.cellH * dpr);
    // the row's baseline as its line box puts it: the font's line box centred in the cell's height
    const baseline = Math.round((grid.cellH * dpr - atlas.glyphHeight) / 2) + atlas.baselinePx;
    const under: number[] = [], glyphs: number[] = [], over: number[] = [];
    const add = (part: Encoded): void => { under.push(...part.under); glyphs.push(...part.glyphs); over.push(...part.over); };
    if (showEdge && edgeRuns) add(encode(edgeRuns, null, 0, rowTop(0), atlas, dpr, baseline));
    for (let y = 0; y < grid.rows; y++) {
      const runs = rowRuns[y];
      if (!runs) continue;
      const sel = selKey(y), top = rowTop(y);
      let row = cache[y];
      if (!row || row.runs !== runs || row.sel !== sel || row.atlas !== atlas || row.epoch !== atlas.epoch || row.top !== top) {
        const part = encode(runs, lastSelection(y), top, rowTop(y + 1) - top, atlas, dpr, baseline);
        row = { ...part, runs, sel, atlas, epoch: atlas.epoch, top };
        cache[y] = row;
      }
      add(row);
    }
    return { width, height, under: new Float32Array(under), glyphs: new Float32Array(glyphs), over: new Float32Array(over) };
  };

  const stopRepaint = host.onRepaint(() => { cache.length = 0; render(); });

  return {
    kind: "webgl2",
    element: text,
    fit(next) {
      grid = next;
      rowRuns.length = Math.min(rowRuns.length, grid.rows);
      cache.length = 0;
      canvas.style.width = `${grid.cols * grid.cellW}px`;
      canvas.style.height = `${(grid.rows + 1) * grid.cellH}px`;
      rebuildMirror();
      render();
    },
    restyle() {
      cache.length = 0;
      render();
    },
    paint(frame, selection, onRow) {
      lastSelection = selection;
      const dirty: number[] = [];
      const changed = frame((y, runs) => {
        if (y < 0 || y >= grid.rows) return;
        rowRuns[y] = runs;
        dirty.push(y);
        mirror[y]!.textContent = rowText(runs);
        onRow(y, runs);
      });
      if (dirty.length > 0) render();
      return { changed, dirty };
    },
    repaint(row, selection, dirty) {
      lastSelection = selection;
      let repainted = false;
      for (let y = 0; y < grid.rows; y++) {
        if (dirty.has(y)) continue;
        const runs = row(y);
        if (!runs) continue;
        rowRuns[y] = runs;
        mirror[y]!.textContent = rowText(runs);
        repainted = true;
      }
      if (repainted) render();
      return repainted;
    },
    reselect(selection) {
      const before = Array.from({ length: grid.rows }, (_, y) => selKey(y));
      lastSelection = selection;
      if (before.some((key, y) => rowRuns[y] && key !== selKey(y))) render();
    },
    paintAbove(pixels, above) {
      if (above !== undefined) edgeRuns = above;
      const show = pixels > 0 && edgeRuns !== null;
      if (show || showEdge) {
        showEdge = show;
        render();
      }
    },
    dispose() {
      stopRepaint();
      canvas.remove();
      text.classList.remove("is-mirror");
    },
  };
}
