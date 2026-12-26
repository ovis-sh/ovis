// xterm.js as it comes from npm, with the addons Ovis would need, set up to look like today's engine.
import { FitAddon } from "@xterm/addon-fit";
import { ImageAddon } from "@xterm/addon-image";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { terminalFileLinkProvider } from "../../../apps/web/src/lib/terminalFileLinks.ts";
import { terminalImageOptions } from "../../../apps/web/src/lib/terminalImages.ts";
import { terminalLineHeight } from "../../../apps/web/src/lib/terminalLineHeight.ts";
import type { ScreenRows } from "../../../apps/web/src/lib/terminalScreen.ts";
import { ANSI, COLORS, FONT_SIZE, fontStackForOthers, realGpu, type Engine, type EngineOptions } from "./engine.ts";

export interface XtermParts { Terminal: typeof Terminal; FitAddon: typeof FitAddon; ImageAddon: typeof ImageAddon; UnicodeGraphemesAddon: typeof UnicodeGraphemesAddon; WebLinksAddon: typeof WebLinksAddon; WebglAddon: typeof WebglAddon }
export const openXterm = (host: HTMLElement, options: EngineOptions): Engine => openParts({ Terminal, FitAddon, ImageAddon, UnicodeGraphemesAddon, WebLinksAddon, WebglAddon }, "xterm", host, options);

export function openParts(parts: XtermParts, name: Engine["name"], host: HTMLElement, options: EngineOptions): Engine {
  const { Terminal, FitAddon, ImageAddon, UnicodeGraphemesAddon, WebLinksAddon, WebglAddon } = parts;
  host.className = "xterm-host";
  const fontFamily = fontStackForOthers();
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = `${FONT_SIZE}px ${fontFamily}`;
  const box = probe.measureText("W");
  const lineHeight = terminalLineHeight(Math.ceil(box.fontBoundingBoxAscent + box.fontBoundingBoxDescent), FONT_SIZE, devicePixelRatio || 1, 1);
  const term = new Terminal({
    allowProposedApi: true, cursorStyle: "block", cursorBlink: true, scrollback: options.scrollback, fontSize: FONT_SIZE, fontFamily, lineHeight,
    theme: { ...ANSI, ...COLORS }, minimumContrastRatio: 4.5, macOptionClickForcesSelection: true, screenReaderMode: options.screenReader ?? false,
    cols: options.cols, rows: options.rows,
    linkHandler: { activate: (_event, uri) => options.onLink?.("osc8", uri), allowNonHttpProtocols: true },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new UnicodeGraphemesAddon());
  term.loadAddon(new WebLinksAddon((_event, uri) => options.onLink?.("url", uri)));
  term.loadAddon(new ImageAddon(terminalImageOptions(options.phone)));
  term.registerLinkProvider(terminalFileLinkProvider(() => term.buffer.active as unknown as ScreenRows, (path) => options.onLink?.("file", path)) as never);
  term.open(host);
  let renderer = "dom";
  if (options.renderer === "webgl" || (options.renderer === "auto" && !options.phone && realGpu())) {
    try { term.loadAddon(new WebglAddon()); renderer = "webgl2"; } catch { /* no WebGL2: the DOM renderer stays */ }
  }
  host.dataset["rendererKind"] = renderer;
  // it keeps the width of every letter it has measured, also one measured before its font had loaded
  // (each font by itself: WebKit does not always tell when all are there)
  let later = 0;
  const measureAgain = (): void => { clearTimeout(later); later = window.setTimeout(() => { term.options.fontFamily = term.options.fontFamily === fontFamily ? `${fontFamily} ` : fontFamily; }, 50); };
  for (const face of document.fonts) if (face.status !== "loaded") face.loaded.then(measureAgain, () => undefined);
  return {
    name, term, raw: term, textarea: term.textarea!, rows: () => term.buffer.active as unknown as ScreenRows, renderer: () => renderer,
    write: (data) => new Promise((resolve) => term.write(data, resolve)),
    resize: (cols, rows) => term.resize(cols, rows),
    fit: () => fit.proposeDimensions() ?? { cols: options.cols, rows: options.rows },
    viewTop: () => term.buffer.active.viewportY, selected: () => term.getSelection(),
    onData: (listener) => void term.onData(listener), screen: () => host.querySelector(".xterm-screen")!.getBoundingClientRect(),
    dispose: () => { clearTimeout(later); term.dispose(); host.replaceChildren(); },
  };
}

