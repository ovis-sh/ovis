import { ShelfPacker, type Slot } from "./packer.ts";

export const ATLAS_SIZE = 2048;

/** what the atlas's glyphs are drawn with; a change of any part starts the atlas over */
export interface AtlasFont {
  readonly family: string;
  /** device pixels */
  readonly size: number;
  readonly cellW: number;
  readonly cellH: number;
}

/** emoji drawn in their own colours, told by what the character is, never by its pixels (no read-back) */
const COLOUR_GLYPH = /\p{Emoji_Presentation}|\ufe0f|\p{Regional_Indicator}|\u20e3/u;

export const isColourGlyph = (text: string): boolean => COLOUR_GLYPH.test(text);

/**
 * One page of glyphs for the page's one context, shared by every pane. A glyph is drawn white on transparent (a colour
 * glyph in its own colours) by a small 2D canvas and uploaded as it is: no pixel is ever read back, so a browser that
 * guards against fingerprinting by noising read-back pixels draws the same text. When the page is full it starts over
 * and `epoch` goes up, and every pane encodes its rows again.
 */
export class GlyphAtlas {
  epoch = 0;
  private readonly packer = new ShelfPacker(ATLAS_SIZE, 1);
  private readonly slots = new Map<string, Slot | null>();
  private readonly scratch = new OffscreenCanvas(1, 1);
  private readonly ctx = this.scratch.getContext("2d", { willReadFrequently: false })!;
  private font: AtlasFont | null = null;
  private fontKey = "";
  private baseline = 0;

  /** the baseline's distance from the top of a cell, in device pixels */
  get baselinePx(): number { return this.baseline; }

  constructor(private readonly gl: WebGL2RenderingContext, readonly texture: WebGLTexture) {}

  /** the cell box and font the glyphs are drawn for; a different one empties the atlas */
  use(font: AtlasFont): void {
    const key = `${font.family}|${font.size}|${font.cellW}|${font.cellH}`;
    if (key === this.fontKey) return;
    this.fontKey = key;
    this.font = font;
    this.ctx.font = `${font.size}px ${font.family}`;
    const metrics = this.ctx.measureText("M");
    const ascent = metrics.fontBoundingBoxAscent, descent = metrics.fontBoundingBoxDescent;
    // the row's baseline as a line box of the cell's height puts it: half the leading above the ascent
    this.baseline = Math.round((font.cellH - (ascent + descent)) / 2 + ascent);
    this.clear();
  }

  /** empties the atlas (full, a late font face, a new font); every pane encodes its rows again */
  clear(): void {
    this.packer.clear();
    this.slots.clear();
    this.epoch++;
  }

  /** the slot of `text` drawn over `cells` columns, drawing it now if it is new; null when it draws nothing or no room is left */
  glyph(text: string, bold: boolean, italic: boolean, cells: number): Slot | null {
    const key = `${bold ? 1 : 0}${italic ? 1 : 0}${cells}${text}`;
    const known = this.slots.get(key);
    if (known !== undefined) return known;
    const font = this.font;
    if (!font) return null;
    const w = Math.max(1, Math.round(font.cellW * cells)), h = Math.max(1, Math.round(font.cellH));
    const slot = this.packer.place(w, h);
    if (!slot) {
      // full: the caller's frame still draws; the next frame starts from an empty atlas
      this.clear();
      return null;
    }
    this.scratch.width = w;
    this.scratch.height = h;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);
    ctx.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}${font.size}px ${font.family}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, 0, this.baseline);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, gl.RGBA, gl.UNSIGNED_BYTE, this.scratch);
    this.slots.set(key, slot);
    return slot;
  }
}
