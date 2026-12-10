import { forcedRenderer, probeGpu, RENDERER_KEY, type GpuProbe, type RendererKind } from "../rendererPick.ts";
import { ATLAS_SIZE, GlyphAtlas } from "./atlas.ts";
import { GLYPH_FLOATS, GLYPH_FRAGMENT, GLYPH_VERTEX, RECT_FLOATS, RECT_FRAGMENT, RECT_VERTEX } from "./shaders.ts";

/** one pane's frame: rectangles drawn first (backgrounds), then glyphs, then rectangles again (lines) */
export interface GlFrame {
  readonly width: number;
  readonly height: number;
  readonly under: Float32Array;
  readonly glyphs: Float32Array;
  readonly over: Float32Array;
}

/** a context lost this long without coming back drops the page to DOM for good */
const RESTORE_WAIT_MS = 1000;
const LOSSES_IN = 60_000;
const MAX_LOSSES = 3;

interface Programs {
  rect: WebGLProgram;
  glyph: WebGLProgram;
  rectVao: WebGLVertexArrayObject;
  glyphVao: WebGLVertexArrayObject;
  rectBuffer: WebGLBuffer;
  glyphBuffer: WebGLBuffer;
  atlas: GlyphAtlas;
}

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`webgl2 shader: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`webgl2 program: ${gl.getProgramInfoLog(program)}`);
  return program;
}

/** a vertex array: the unit quad at location 0, then the per-instance attributes of `sizes` floats each */
function instanced(gl: WebGL2RenderingContext, quad: WebGLBuffer, sizes: readonly number[]): { vao: WebGLVertexArrayObject; buffer: WebGLBuffer } {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const buffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = sizes.reduce((a, b) => a + b, 0) * 4;
  let offset = 0;
  sizes.forEach((size, i) => {
    gl.enableVertexAttribArray(i + 1);
    gl.vertexAttribPointer(i + 1, size, gl.FLOAT, false, stride, offset);
    gl.vertexAttribDivisor(i + 1, 1);
    offset += size * 4;
  });
  gl.bindVertexArray(null);
  return { vao, buffer };
}

function build(gl: WebGL2RenderingContext): Programs {
  const quad = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const rect = instanced(gl, quad, [4, 4]);
  const glyph = instanced(gl, quad, [4, 4, 4, 1]);
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, ATLAS_SIZE, ATLAS_SIZE);
  for (const param of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, param, gl.NEAREST);
  for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, param, gl.CLAMP_TO_EDGE);
  return {
    rect: compile(gl, RECT_VERTEX, RECT_FRAGMENT), glyph: compile(gl, GLYPH_VERTEX, GLYPH_FRAGMENT),
    rectVao: rect.vao, rectBuffer: rect.buffer, glyphVao: glyph.vao, glyphBuffer: glyph.buffer,
    atlas: new GlyphAtlas(gl, texture),
  };
}

/**
 * The page's one WebGL2 context, drawing into an OffscreenCanvas each pane's frame in turn and handing the picture to
 * the pane's own canvas (bitmaprenderer). Browsers keep about 16 contexts per page, so 50 panes share this one. When the
 * context is lost every pane keeps its last picture; one that does not come back within a second, or a third loss within
 * a minute, drops the page to DOM for good (`dropped`, then `onDrop`).
 */
export class GlHost {
  dropped = false;
  readonly gpu: GpuProbe;
  private programs: Programs | null;
  private readonly losses: number[] = [];
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly dropListeners = new Set<() => void>();
  private readonly repaintListeners = new Set<() => void>();
  /** taken before any loss: a lost context answers getExtension with null, so it could not be asked for then */
  private readonly loseContext: WEBGL_lose_context | null;

  private constructor(private readonly canvas: OffscreenCanvas, private readonly gl: WebGL2RenderingContext) {
    this.gpu = probeGpu(gl);
    this.loseContext = gl.getExtension("WEBGL_lose_context");
    this.programs = build(gl);
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.programs = null;
      const now = performance.now();
      this.losses.push(now);
      while (this.losses.length > 0 && now - this.losses[0]! > LOSSES_IN) this.losses.shift();
      if (this.losses.length >= MAX_LOSSES) this.drop(`the context was lost ${MAX_LOSSES} times in a minute`);
      else this.restoreTimer ??= setTimeout(() => this.drop("the context did not come back within a second"), RESTORE_WAIT_MS);
    });
    canvas.addEventListener("webglcontextrestored", () => {
      if (this.dropped) return;
      try {
        this.programs = build(gl);
      } catch (error) {
        // a context that came back but cannot build its programs draws nothing: the page goes to DOM now
        this.drop(`the context came back but could not draw (${String(error)})`);
        return;
      }
      if (this.restoreTimer !== null) clearTimeout(this.restoreTimer);
      this.restoreTimer = null;
      this.repaint();
    });
    // a face that loads late (the Hangul and icon fonts load on demand) changes glyphs a slot already holds: start over
    document.fonts?.addEventListener("loadingdone", () => {
      if (!this.programs || this.dropped) return;
      this.programs.atlas.fontsChanged();
      this.repaint();
    });
  }

  /** a host, or null where this browser cannot draw this way (no OffscreenCanvas WebGL2, no bitmaprenderer, a small texture limit) */
  static create(): GlHost | null {
    if (typeof OffscreenCanvas === "undefined" || typeof document === "undefined") return null;
    if (!document.createElement("canvas").getContext("bitmaprenderer")) return null;
    const canvas = new OffscreenCanvas(1, 1);
    // no failIfMajorPerformanceCaveat: a forced WebGL2 must draw on a software GPU too; the automatic pick reads `gpu`
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
    if (!gl || typeof canvas.transferToImageBitmap !== "function") return null;
    if ((gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) < ATLAS_SIZE) return null;
    try {
      return new GlHost(canvas, gl);
    } catch {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return null;
    }
  }

  get atlas(): GlyphAtlas | null { return this.programs?.atlas ?? null; }

  onDrop(listener: () => void): () => void {
    this.dropListeners.add(listener);
    return () => this.dropListeners.delete(listener);
  }

  /** told when every pane must draw again: the context came back, or the glyphs were drawn again */
  onRepaint(listener: () => void): () => void {
    this.repaintListeners.add(listener);
    return () => this.repaintListeners.delete(listener);
  }

  /** a frame that does not fit an empty atlas cannot be drawn this way: the page goes to DOM */
  giveUp(): void {
    // after the frame that found it returns: the DOM layer then starts from a full paint, not from that frame's rows
    queueMicrotask(() => this.drop("a frame's glyphs do not fit an empty atlas"));
  }

  private repaint(): void {
    for (const listener of this.repaintListeners) listener();
  }

  /** draws `frame` and hands it to `target`; false when the context is lost (the pane keeps its last picture) */
  present(target: ImageBitmapRenderingContext, frame: GlFrame): boolean {
    const p = this.programs;
    if (!p || this.dropped || frame.width < 1 || frame.height < 1) return false;
    const { gl, canvas } = this;
    if (canvas.width !== frame.width) canvas.width = frame.width;
    if (canvas.height !== frame.height) canvas.height = frame.height;
    gl.viewport(0, 0, frame.width, frame.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const rects = (data: Float32Array): void => {
      if (data.length === 0) return;
      gl.useProgram(p.rect);
      gl.uniform2f(gl.getUniformLocation(p.rect, "size"), frame.width, frame.height);
      gl.bindVertexArray(p.rectVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, p.rectBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.length / RECT_FLOATS);
    };
    rects(frame.under);
    if (frame.glyphs.length > 0) {
      gl.useProgram(p.glyph);
      gl.uniform2f(gl.getUniformLocation(p.glyph, "size"), frame.width, frame.height);
      gl.uniform2f(gl.getUniformLocation(p.glyph, "atlasSize"), ATLAS_SIZE, ATLAS_SIZE);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, p.atlas.texture);
      gl.uniform1i(gl.getUniformLocation(p.glyph, "atlas"), 0);
      gl.bindVertexArray(p.glyphVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, p.glyphBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, frame.glyphs, gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.glyphs.length / GLYPH_FLOATS);
    }
    rects(frame.over);
    gl.bindVertexArray(null);
    target.transferFromImageBitmap(canvas.transferToImageBitmap());
    return true;
  }

  /** for browser scripts: lose the context on purpose (resolved once the loss was handled), and give it back */
  loseForTest(): Promise<void> {
    if (!this.loseContext) return Promise.reject(new Error("WEBGL_lose_context is not available"));
    // resolved in the task after the loss event: a context lets itself be restored only once that event's dispatch ended
    const lost = new Promise<void>((resolve) => this.canvas.addEventListener("webglcontextlost", () => {
      const next = new MessageChannel();
      next.port1.onmessage = () => { next.port1.close(); resolve(); };
      next.port2.postMessage(null);
    }, { once: true }));
    this.loseContext?.loseContext();
    return lost;
  }
  /** resolved once the context came back and the panes drew again, or the page dropped to DOM instead */
  restoreForTest(): Promise<void> {
    if (!this.loseContext) return Promise.reject(new Error("WEBGL_lose_context is not available"));
    const settled = new Promise<void>((resolve) => {
      const done = (): void => { stopRepaint(); stopDrop(); resolve(); };
      const stopRepaint = this.onRepaint(done);
      const stopDrop = this.onDrop(done);
    });
    this.loseContext?.restoreContext();
    return settled;
  }

  private drop(reason: string): void {
    if (this.dropped) return;
    this.dropped = true;
    console.warn(`WebGL2 text layer: ${reason}; the page draws its terminals with DOM until it reloads`);
    if (this.restoreTimer !== null) clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
    for (const listener of this.dropListeners) listener();
  }
}

let host: GlHost | null | undefined;

/** the page's host, made on first use; null for good where the browser cannot draw this way or the page dropped to DOM */
export function glHost(): GlHost | null {
  if (host === undefined) host = GlHost.create();
  return host && !host.dropped ? host : null;
}

function storedRenderer(): string | null {
  try { return localStorage.getItem(RENDERER_KEY); } catch { return null; }
}

/**
 * The text layer a terminal asks for. Only the force switch picks WebGL2 for now: the automatic pick keeps DOM until
 * WebGL2's look and numbers on real GPUs are signed off. A forced page also gets the context-loss hooks scripts use.
 */
export function pageRendererKind(): RendererKind {
  if (typeof location === "undefined" || forcedRenderer(location.search, storedRenderer()) !== "webgl2") return "dom";
  const page = glHost();
  if (!page) return "dom";
  (globalThis as { ovisRendererTest?: unknown }).ovisRendererTest ??= { lose: () => page.loseForTest(), restore: () => page.restoreForTest() };
  return "webgl2";
}
