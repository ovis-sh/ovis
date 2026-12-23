// Today's engine, mounted with the options useTerminalMount.ts gives it.
import { hyperlinkProvider } from "../../../apps/web/src/lib/ghostty/hyperlinks.ts";
import { terminalFileLinkProvider } from "../../../apps/web/src/lib/terminalFileLinks.ts";
import { terminalImageOptions } from "../../../apps/web/src/lib/terminalImages.ts";
import { fitLineHeight } from "../../../apps/web/src/lib/terminalLineHeight.ts";
import { viewRows } from "../../../apps/web/src/lib/terminalScreen.ts";
import { webLinkProvider } from "../../../apps/web/src/lib/terminalSelection/webLinks.ts";
import { GhosttyTerminal } from "../../../apps/web/src/lib/ghostty/terminal.ts";
import { COLORS, FONT_SIZE, fontStack, type Engine, type EngineOptions } from "./engine.ts";

export function openOvis(host: HTMLElement, options: EngineOptions): Engine {
  host.className = "pane-terminal";
  if (options.renderer !== "auto") localStorage.setItem("ovis:renderer", JSON.stringify(options.renderer === "webgl" ? "webgl2" : "dom"));
  else localStorage.removeItem("ovis:renderer");
  // Ghostty counts bytes: 10,000 lines are the app's own 10 MB
  const term = new GhosttyTerminal({
    cursorStyle: "block", cursorBlink: true, scrollback: options.scrollback * 1000, fontSize: FONT_SIZE,
    fontFamily: fontStack(), theme: { ...COLORS }, minimumContrastRatio: 4.5, macOptionClickForcesSelection: true,
    cols: options.cols, rows: options.rows,
  });
  fitLineHeight(term, 1);
  term.registerLinkProvider(hyperlinkProvider(() => viewRows(term), () => true, (_event, uri) => options.onLink?.("osc8", uri)));
  term.registerLinkProvider(webLinkProvider(() => viewRows(term), (_event, uri) => options.onLink?.("url", uri)));
  term.registerLinkProvider(terminalFileLinkProvider(() => viewRows(term), (path) => options.onLink?.("file", path)));
  term.pictureLimits = terminalImageOptions(options.phone);
  term.open(host);
  term.resize(options.cols, options.rows);
  if (options.phone) term.setNativeScroll(true);
  return {
    name: "ovis", term, raw: term, textarea: term.textarea!, rows: () => viewRows(term),
    renderer: () => host.getAttribute("data-renderer-kind") ?? "dom",
    write: (data) => new Promise((resolve) => term.write(data, resolve)),
    resize: (cols, rows) => term.resize(cols, rows),
    fit: () => term.fitter().proposeDimensions() ?? { cols: options.cols, rows: options.rows },
    viewTop: () => viewRows(term).viewportY, selected: () => term.getSelection(),
    onData: (listener) => void term.onData(listener), screen: () => host.querySelector(".xterm-screen")!.getBoundingClientRect(),
    dispose: () => { term.element?.remove(); term.dispose(); },
  };
}

