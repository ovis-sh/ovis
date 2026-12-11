import { cellPaint, keepsGlyphColor } from "../cellPaint.ts";
import { isKittyPlaceholder } from "../domRows.ts";
import { glyphBox, mayBePrivateUse } from "../glyphBox.ts";
import type { DrawnRun, RendererFallback, RendererStyle } from "../renderer.ts";
import type { Grid, RowSelection, TextLayer } from "../textLayer.ts";
import { STYLE_BOLD, STYLE_ITALIC, type GhosttyColors, type GhosttyRun } from "../vt.ts";
import { isColourGlyph, type GlyphAtlas } from "./atlas.ts";
import { selectionSpans, shownCells } from "./cells.ts";
import { cellLines } from "./lines.ts";
import { orderMoves, RowSlots } from "./slots.ts";
import { PASSES, PER_CELL, type BackdropPane, type GlHost, type Pass, type PaneBuffers } from "./host.ts";
import { PanePlace } from "./place.ts";
import { GLYPH_FLOATS, RECT_FLOATS } from "./shaders.ts";

type Rgba = readonly [number, number, number, number];
/** the predicted-typing underline of PaneTerminal.css: 45% of the ink, 2 CSS pixels under the baseline */
const PREDICTED_ALPHA = 0.45;
const PREDICTED_OFFSET = 2;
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

/**
 * what a row draws, as one string: two rows with equal keys encode to the same instances, so a row that moved keeps the
 * slot it was written into
 */
export function rowKey(runs: readonly GhosttyRun[] | null): string {
  if (!runs) return "";
  // every string field is written with its length first, so no text a cell or a colour holds can pass for a boundary
  const field = (text: string): string => `${text.length}:${text}`;
  let key = "";
  for (const run of runs) {
    key += `${run.x},${run.flags},${(run as DrawnRun).predicted ? 1 : 0},${run.cells.length},${field(run.fg ?? "")}${field(run.bg ?? "")}`;
    for (const cell of run.cells) key += field(cell.text) + (cell.wide ? "W" : "N");
  }
  return key;
}

/** one pass of one row, written in place and handed to the GPU as a view; the rest of the slot is zeros */
class RowScratch {
  data = new Float32Array(0);
  length = 0;
  reset(size: number): void {
    if (this.data.length !== size) this.data = new Float32Array(size);
    else this.data.fill(0, 0, this.length);
    this.length = 0;
  }
  push4(a: number, b: number, c: number, d: number): void {
    const { data } = this;
    data[this.length] = a; data[this.length + 1] = b; data[this.length + 2] = c; data[this.length + 3] = d;
    this.length += 4;
  }
  push1(a: number): void { this.data[this.length++] = a; }
}

/**
 * The WebGL2 text layer: the pane's rows drawn on the page's backdrop (host.ts) in the pane's own box, and in the pane a
 * mirror of the rows as plain text (transparent) so screen readers, copy and scripts that read row text keep working.
 * The picture has one row more on top, where the row over the first is drawn while the view sits between rows.
 *
 * A scroll hands every row over as changed, though most only moved. Each grid row is drawn from a GPU slot (RowSlots):
 * a changed row whose content a slot already holds is drawn from that slot where the row is now (the slot's place,
 * shaders.ts), and only new content is encoded. The mirror keeps one row element a text the same way and moves the
 * elements into order, so a scroll of k lines writes k rows of text, not the screen.
 */
export function createGlRows(text: HTMLElement, host: GlHost, currentStyle: () => RendererStyle, palette: () => GhosttyColors, fallback: (reason: RendererFallback) => void): TextLayer {
  /** asks for this pane alone to draw with DOM, after the call that found it returns (this layer is then disposed) */
  // nothing is asked once the layer is gone: its terminal may have been closed, or swapped to DOM, in between
  let gone = false;
  const leave = (reason: RendererFallback): void => queueMicrotask(() => { if (!gone) fallback(reason); });
  text.classList.add("is-mirror");
  /** how far the view sits down into the row over the first, in CSS pixels (shift) */
  let shift = 0;
  const dprNow = (): number => (typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1);
  const place = new PanePlace(text.parentElement ?? text, host);
  // the pane's frame lets the backdrop show through it; the attribute is the layer's, React writes the frame's class
  const frame = text.closest(".pane-frame");
  frame?.setAttribute("data-backdrop-pane", "");
  const backdropPane: BackdropPane = {
    drawn: null,
    place: () => {
      // a peek over the chat lies on the chat's own surfaces, which cover the backdrop: seen whenever the pane is placed,
      // output or not (the stack's class is watched, place.ts)
      if (text.closest(".terminal-stack.is-peek")) { leave("chat-peek"); return null; }
      return place.read(dprNow());
    },
    forgetPlace: () => place.invalidate(),
    drawAt(at) {
      // an idle pane drawn again because another moved: its rows may point at glyphs the shared atlas has since replaced
      if (!fresh() && !prepare()) return;
      if (!host.current(pane, grid.rows, grid.cols)) return;
      const dpr = dprNow();
      const width = Math.round(grid.cols * grid.cellW * dpr), height = Math.round((grid.rows + 1) * grid.cellH * dpr);
      const area = { x: at.x, y: at.y - rowTop(0, dpr) + Math.round(shift * dpr), width, height };
      if (host.drawPane(pane, area, at.clip)) backdropPane.drawn = at.clip;
    },
  };
  const forgetPane = host.addPane(backdropPane);
  let grid: Grid = { cols: 0, rows: 0, cellW: 0, cellH: 0 };
  const rowRuns: (readonly GhosttyRun[] | undefined)[] = [];
  let pane: PaneBuffers | null = null;
  /** grid row to GPU slot; the row over the first has slot `grid.rows` of its own */
  let gpuSlots = new RowSlots(0);
  /** the runs and selection each row was last given a slot for: a row that still has both is not looked at again */
  const seen: ({ readonly runs: readonly GhosttyRun[] | null; readonly sel: string } | undefined)[] = [];
  let edgeWritten: { readonly runs: readonly GhosttyRun[] | null; readonly sel: string; readonly epoch: number; readonly pane: PaneBuffers } | null = null;
  let places = new Float32Array(0);
  /** grid row to mirror row element, by the row's text */
  let textSlots = new RowSlots(0);
  let mirrorRows: HTMLDivElement[] = [];
  let mirrorSpans: HTMLSpanElement[] = [];
  /** the mirror rows in their order in the page */
  let mirrorOrder: HTMLDivElement[] = [];
  const scratch: Record<Pass, RowScratch> = { under: new RowScratch(), glyphs: new RowScratch(), over: new RowScratch() };
  let edgeRuns: readonly GhosttyRun[] | null = null;
  let showEdge = false;
  let lastSelection: RowSelection = () => null;
  const selKey = (y: number): string => { const s = lastSelection(y); return s === null ? "" : `${s[0]},${s[1]}`; };

  /** everything on the GPU is stale (new buffers, an atlas or a style started over): every row is encoded again */
  /** the atlas generation and the scale every slot on the GPU was written with */
  const written = { epoch: -1, dpr: 0 };
  const forgetGpu = (): void => {
    written.epoch = -1;
    gpuSlots.reset();
    seen.length = 0;
    edgeWritten = null;
  };

  /** the mirror shows `changed` (row to text): rows whose text a mirror row holds take that element, the rest are written */
  const mirror = (changed: ReadonlyMap<number, string>): void => {
    if (changed.size === 0) return;
    for (const [y, slot] of textSlots.assign(changed)) {
      mirrorSpans[slot]!.textContent = changed.get(y)!;
      host.counts.mirrorWrites++;
    }
    const expected = Array.from({ length: grid.rows }, (_, y) => mirrorRows[textSlots.slotOf(y)]!);
    for (const [row, before] of orderMoves(mirrorOrder, expected)) text.insertBefore(row, before);
    mirrorOrder = expected;
  };

  const rebuildMirror = (): void => {
    text.textContent = "";
    textSlots = new RowSlots(grid.rows);
    mirrorRows = [];
    mirrorSpans = [];
    for (let y = 0; y < grid.rows; y++) {
      const row = document.createElement("div");
      row.className = "ghostty-row";
      const span = document.createElement("span");
      row.append(span);
      text.append(row);
      mirrorRows.push(row);
      mirrorSpans.push(span);
    }
    mirrorOrder = [...mirrorRows];
    mirror(new Map(Array.from({ length: grid.rows }, (_, y) => [y, rowRuns[y] ? rowText(rowRuns[y]!) : ""])));
  };

  /**
   * encodes `runs` into the scratch of each pass and writes them to `slot`, from the top of the row: where the row is
   * drawn is the slot's place. A background is as tall as the row it is drawn in (height -1, shaders.ts)
   */
  const writeRow = (target: PaneBuffers, slot: number, runs: readonly GhosttyRun[] | null, spans: ReturnType<typeof selectionSpans>, height: number, atlas: GlyphAtlas, dpr: number, baseline: number): void => {
    const { rect, cells: selected } = spans;
    const cols = target.cols;
    scratch.under.reset(cols * PER_CELL.under * RECT_FLOATS);
    scratch.glyphs.reset(cols * PER_CELL.glyphs * GLYPH_FLOATS);
    scratch.over.reset(cols * PER_CELL.over * RECT_FLOATS);
    const { under, glyphs, over } = scratch;
    const style = currentStyle();
    const colors = palette();
    const left = (x: number): number => Math.round(x * grid.cellW * dpr);
    const line = Math.max(1, Math.round(dpr));
    // the selection under the row's text, one rectangle over its columns in the selection's colour, as the DOM selection
    // layer draws it (layers.ts paintSelection); a selected cell leaves its own background out (cellPaint)
    if (rect !== null && rect[1] > rect[0]) {
      const [r, g, b, a] = rgba(style.theme?.selectionBackground ?? colors.foreground);
      const x0 = left(rect[0]), x1 = left(Math.min(rect[1], cols));
      if (x1 > x0) { under.push4(x0, 0, x1 - x0, -1); under.push4(r, g, b, a); }
    }
    for (const run of runs ?? []) {
      let x = run.x;
      for (const cell of run.cells) {
        const cells = cell.wide ? 2 : 1;
        const shown = shownCells(x, cells, cols);
        if (shown === 0) break;
        // a wide cell is selected by its first column alone, as a copy takes it
        const inside = selected !== null && x >= selected[0] && x < selected[1];
        const placeholder = isKittyPlaceholder(cell.text);
        const paint = cellPaint(run, inside, style, colors);
        const x0 = left(x), x1 = left(x + shown);
        if (paint.background) {
          const [r, g, b, a] = rgba(paint.background);
          under.push4(x0, 0, x1 - x0, -1); under.push4(r, g, b, a);
        }
        const [r, g, b, a] = rgba(paint.fgAdjusted && keepsGlyphColor(cell.text) ? paint.ink(paint.original) : paint.ink(paint.foreground) ?? colors.foreground);
        if (!placeholder && cell.text.trim() !== "") {
          const glyph = atlas.glyph(cell.text, (run.flags & STYLE_BOLD) !== 0, (run.flags & STYLE_ITALIC) !== 0, cells);
          // the slot is the font's own box: drawn at the cell's left edge on the row's baseline, never stretched
          // and clipped to its cells, as the DOM rows clip it: ink past the cell's rounded edge would cross into the next
          if (glyph) {
            // a symbol wider than its cell is fitted to it as the DOM rows fit it (glyphBox): a Powerline separator is
            // narrowed to the cell, an icon drawn smaller on the baseline; anything else is clipped to its cells
            const fit = !cell.wide && mayBePrivateUse(cell.text) ? glyphBox(cell, glyph.natural / dpr, style.fontSize, grid.cellW) : null;
            const scale = fit?.kind === "icon" ? fit.fontSize / style.fontSize : 1;
            const clipped = Math.min(glyph.w, x1 - x0);
            const width = fit?.kind === "powerline" ? x1 - x0 : fit?.kind === "icon" ? Math.min(Math.round(glyph.w * scale), x1 - x0) : clipped;
            // the glyph's own advance, never past its slot (the packer's gutter is not cleared when it starts over)
            const inked = Math.min(glyph.w, Math.ceil(glyph.natural));
            const source = fit ? Math.min(inked, fit.kind === "icon" ? Math.round(width / scale) : inked) : clipped;
            glyphs.push4(x0, baseline - Math.round(atlas.baselinePx * scale), width, Math.round(glyph.h * scale));
            glyphs.push4(glyph.x, glyph.y, source, glyph.h);
            glyphs.push4(r, g, b, a);
            glyphs.push1(isColourGlyph(cell.text) ? 1 : 0);
          }
        }
        if (!placeholder) {
          for (const kind of cellLines(run.flags, (run as DrawnRun).predicted === true)) {
            const y = kind === "strike" ? Math.round(height / 2) : Math.min(height - line, baseline + (kind === "predicted" ? PREDICTED_OFFSET : 1) * line);
            over.push4(x0, y, x1 - x0, line);
            over.push4(r, g, b, kind === "predicted" ? a * PREDICTED_ALPHA : a);
          }
        }
        x += cells;
      }
    }
    for (const pass of PASSES) host.writeRow(target, pass, slot, scratch[pass].data);
    host.counts.encoded++;
  };

  /** whether the rows on the GPU were written with the atlas generation and the scale in use now */
  const fresh = (): boolean => host.atlas !== null && written.epoch === host.atlas.epoch && written.dpr === dprNow();

  /** draws the pane on the backdrop: alone in its box, or composed with every pane when any of them moved */
  const render = (): void => {
    if (prepare()) host.show(backdropPane);
  };

  /**
   * brings the rows on the GPU up to date (the changed ones, or all of them when the atlas or the scale moved since they
   * were written); false when there is nothing to draw
   */
  const prepare = (): boolean => {
    const atlas = host.atlas;
    if (!atlas || grid.cols === 0 || grid.rows === 0) return false;
    const dpr = dprNow();
    const style = currentStyle();
    atlas.use({ family: style.fontFamily, size: style.fontSize * dpr });
    if (!host.current(pane, grid.rows, grid.cols)) {
      pane = host.paneBuffers(grid.rows, grid.cols, pane);
      gpuSlots = new RowSlots(grid.rows);
      forgetGpu();
      if (!pane) return false;
    }
    // the slots hold glyph places of the atlas generation, and pixel boxes of the scale, they were written with: the
    // atlas is the page's, so another pane (a font of its own, a full atlas) can have started it over since
    if (written.epoch !== atlas.epoch || written.dpr !== dpr) forgetGpu();
    // a frame samples one generation of the atlas: when it filled while rows were written, every row is written again
    // from an empty atlas, and a frame that fills an empty atlas cannot be drawn this way
    for (let attempt = 0; attempt < 2; attempt++) {
      const epoch = atlas.epoch;
      writeChanged(pane, atlas, dpr);
      if (atlas.epoch === epoch) {
        written.epoch = epoch;
        written.dpr = dpr;
        host.placeRows(pane, placed(dpr));
        return true;
      }
      // rows encoded across the reset hold slots of both generations: none of them is kept, and the retry starts empty
      forgetGpu();
      atlas.clear();
    }
    // its glyphs do not fit even an empty atlas: this pane draws with DOM, the others keep the backdrop
    leave("atlas-full");
    return false;
  };

  const rowTop = (y: number, dpr: number): number => Math.round((y + 1) * grid.cellH * dpr);

  /** each slot's top and height on the canvas: a grid row's where the row is now, the row over the first's above it */
  const placed = (dpr: number): Float32Array => {
    if (places.length !== (grid.rows + 1) * 2) places = new Float32Array((grid.rows + 1) * 2);
    for (let y = 0; y < grid.rows; y++) {
      const slot = gpuSlots.slotOf(y), top = rowTop(y, dpr);
      places[slot * 2] = top;
      places[slot * 2 + 1] = rowTop(y + 1, dpr) - top;
    }
    // the row over the first is drawn only while the view sits between rows; else it is placed off the canvas
    const edge = rowTop(0, dpr);
    places[grid.rows * 2] = showEdge ? 0 : -2 * edge;
    places[grid.rows * 2 + 1] = edge;
    return places;
  };

  /** writes the rows whose content (with their selection) is in no slot yet; rows that only moved keep their slot */
  const writeChanged = (target: PaneBuffers, atlas: GlyphAtlas, dpr: number): void => {
    const height = Math.round(grid.cellH * dpr);
    // the row's baseline as its line box puts it: the font's line box centred in the cell's height
    const baseline = Math.round((grid.cellH * dpr - atlas.glyphHeight) / 2) + atlas.baselinePx;
    // the row over the first shows its strip of the selection too while the view sits between rows (paintSelection)
    const edgeSel = showEdge ? selKey(-1) : "";
    if (!edgeWritten || edgeWritten.runs !== edgeRuns || edgeWritten.sel !== edgeSel || edgeWritten.epoch !== atlas.epoch || edgeWritten.pane !== target) {
      writeRow(target, grid.rows, edgeRuns, selectionSpans(-1, showEdge ? lastSelection(-1) : null), height, atlas, dpr, baseline);
      edgeWritten = { runs: edgeRuns, sel: edgeSel, epoch: atlas.epoch, pane: target };
    }
    const changed = new Map<number, string>();
    for (let y = 0; y < grid.rows; y++) {
      const runs = rowRuns[y] ?? null, sel = selKey(y), was = seen[y];
      if (was && was.runs === runs && was.sel === sel) continue;
      changed.set(y, `${rowKey(runs)}\u0000${sel}`);
      seen[y] = { runs, sel };
    }
    for (const [y, slot] of gpuSlots.assign(changed)) writeRow(target, slot, rowRuns[y] ?? null, selectionSpans(y, lastSelection(y)), height, atlas, dpr, baseline);
  };

  const stopRepaint = host.onRepaint(() => { forgetGpu(); render(); });
  // a resized backdrop is empty: every pane draws again, where it is now

  return {
    kind: "webgl2",
    element: text,
    fit(next) {
      grid = next;
      rowRuns.length = Math.min(rowRuns.length, grid.rows);
      // the cells' size moved every instance: nothing on the GPU holds
      forgetGpu();
      place.invalidate();
      rebuildMirror();
      render();
    },
    restyle() {
      forgetGpu();
      render();
    },
    paint(frame, selection, onRow) {
      lastSelection = selection;
      const dirty: number[] = [];
      const texts = new Map<number, string>();
      const changed = frame((y, runs) => {
        if (y < 0 || y >= grid.rows) return;
        rowRuns[y] = runs;
        dirty.push(y);
        texts.set(y, rowText(runs));
        onRow(y, runs);
      });
      mirror(texts);
      if (dirty.length > 0) render();
      return { changed, dirty };
    },
    repaint(row, selection, dirty) {
      lastSelection = selection;
      const texts = new Map<number, string>();
      for (let y = 0; y < grid.rows; y++) {
        if (dirty.has(y)) continue;
        const runs = row(y);
        if (!runs) continue;
        rowRuns[y] = runs;
        texts.set(y, rowText(runs));
      }
      mirror(texts);
      if (texts.size > 0) render();
      return texts.size > 0;
    },
    redrawRows(ys, row, selection) {
      lastSelection = selection;
      const texts = new Map<number, string>();
      for (const y of ys) {
        if (y < 0 || y >= grid.rows) continue;
        const runs = row(y);
        rowRuns[y] = runs;
        texts.set(y, rowText(runs));
      }
      mirror(texts);
      if (texts.size > 0) render();
      return texts.size > 0;
    },
    reselect(selection) {
      lastSelection = selection;
      // against the selection each row was last written with: a frame with no output has already taken the new one
      if (rowRuns.some((runs, y) => runs && seen[y]?.sel !== selKey(y))) render();
    },
    paintAbove(pixels, above) {
      if (above !== undefined) edgeRuns = above;
      const show = pixels > 0 && edgeRuns !== null;
      // the backdrop is not moved with the pane's layer parts: the view's offset is drawn into the picture
      if (show || showEdge || pixels !== shift) {
        showEdge = show;
        shift = pixels;
        render();
      }
    },
    dispose() {
      gone = true;
      stopRepaint();
      // the backdrop composes the panes left: nothing of this one stays on it
      forgetPane();
      place.dispose();
      host.freePane(pane);
      pane = null;
      text.classList.remove("is-mirror");
      // the frame stays see-through while another layer in it still draws on the backdrop
      if (!frame?.querySelector(".ghostty-text.is-mirror")) frame?.removeAttribute("data-backdrop-pane");
    },
  };
}
