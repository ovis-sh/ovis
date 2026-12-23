// The next xterm.js, 6.1.0-beta.340 and its addons: does it take back what the stable one loses?
import { FitAddon } from "xterm-beta-fit";
import { ImageAddon } from "xterm-beta-image";
import { UnicodeGraphemesAddon } from "xterm-beta-graphemes";
import { WebLinksAddon } from "xterm-beta-links";
import { WebglAddon } from "xterm-beta-webgl";
import { Terminal } from "xterm-beta";
import type { Engine, EngineOptions } from "./engine.ts";
import { openParts, type XtermParts } from "./xterm.ts";

export const openXtermBeta = (host: HTMLElement, options: EngineOptions): Engine =>
  openParts({ Terminal, FitAddon, ImageAddon, UnicodeGraphemesAddon, WebLinksAddon, WebglAddon } as unknown as XtermParts, "xterm-beta", host, options);
