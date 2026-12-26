// The page the measurements drive (run/*.ts) and a person can open: one terminal, fed a recording. `window.trial` is its interface.
import { FakeShell } from "./shell.ts";
import { ANSI, gpuName, type Engine, type EngineName, type EngineOptions } from "./engine.ts";
import { openEngine } from "./engines.ts";
import { loadRecording, type Recording } from "./recording.ts";
import { createSecretScreen } from "../../../apps/web/src/lib/secretScreen.ts";
import type { ScreenCell, ScreenRows } from "../../../apps/web/src/lib/terminalScreen.ts";

export interface CellRecord { t: string; w: number; f: string; b: string; a: string }
export interface Dump { cols: number; rows: number; length: number; cursor: [number, number]; type: string; cells: CellRecord[][] }

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const recordings = new Map<string, Promise<Recording>>();
const recordingOf = (name: string): Promise<Recording> => {
  let found = recordings.get(name);
  if (!found) recordings.set(name, found = loadRecording(name));
  return found;
};

let engine: Engine | null = null;
const links: [string, string][] = [];
const sent: string[] = [];
const host = document.getElementById("host") as HTMLElement;

/** a palette colour as the colour it is: wterm gives nothing else */
function paletteColor(index: number): string {
  if (index < 16) return Object.values(ANSI)[index]!.toLowerCase();
  const level = (step: number): number => step === 0 ? 0 : 55 + step * 40, at = index - 16, grey = 8 + (index - 232) * 10;
  return hex(index < 232 ? (level(Math.floor(at / 36)) << 16) + (level(Math.floor(at / 6) % 6) << 8) + level(at % 6) : grey * 0x10101);
}
const hex = (value: number): string => `#${value.toString(16).padStart(6, "0")}`;
const foreground = (cell: ScreenCell): string => cell.isFgDefault() ? "" : cell.isFgRGB() ? hex(cell.getFgColor()) : paletteColor(cell.getFgColor());
const background = (cell: ScreenCell): string => cell.isBgDefault() ? "" : cell.isBgRGB() ? hex(cell.getBgColor()) : paletteColor(cell.getBgColor());

/** rows `from`..`to` of the buffer, cell by cell, in one form for both engines (a blank cell and a space are the same picture) */
function dump(rows: ScreenRows, cols: number, height: number, type: string, whole = false): Dump {
  const cells: CellRecord[][] = [];
  for (let y = whole ? 0 : rows.baseY; y < rows.length; y++) {
    const line = rows.getLine(y);
    const row: CellRecord[] = [];
    for (let x = 0; x < cols; x++) {
      const cell = line?.getCell(x);
      if (!cell) { row.push({ t: " ", w: 1, f: "", b: "", a: "" }); continue; }
      const width = cell.getWidth();
      const attributes = [cell.isBold() && "b", cell.isDim() && "d", cell.isItalic() && "i", cell.isUnderline() && "u", cell.isStrikethrough() && "s", cell.isOverline() && "o", cell.isInverse() && "v", cell.isInvisible() && "h"].filter(Boolean).join("");
      row.push({ t: width === 0 ? "" : cell.getChars() || " ", w: width, f: foreground(cell), b: background(cell), a: attributes });
    }
    cells.push(row);
  }
  return { cols, rows: height, length: rows.length, cursor: [rows.cursorX, rows.cursorY], type, cells };
}

async function open(name: EngineName, options: EngineOptions): Promise<{ renderer: string; openMs: number; cell: { width: number; height: number } }> {
  engine?.dispose();
  host.replaceChildren();
  links.length = sent.length = 0;
  const start = performance.now();
  engine = await openEngine(name, host, { ...options, onLink: (kind, target) => links.push([kind, target]) });
  engine.onData((data) => sent.push(data));
  await engine.write("");
  await frame();
  const openMs = performance.now() - start;
  const screen = engine.screen();
  return { renderer: engine.renderer(), openMs, cell: { width: screen.width / options.cols, height: screen.height / options.rows } };
}

/** every byte as fast as the engine takes it, resizes in their places */
async function replay(name: string, resizes = true, joined = false): Promise<void> {
  const recording = await recordingOf(name);
  // `joined`: the bytes between two resizes in one write, for a check of what comes after them
  const events = joined ? recording.events.reduce<Recording["events"]>((all, event) => {
    const last = all.at(-1);
    if (event[1] === "o" && last?.[1] === "o") last[2] = `${last[2] as string}${event[2] as string}`; else if (event[1] === "o" || resizes) all.push([...event]);
    return all;
  }, []) : recording.events;
  for (const [, kind, data] of events) {
    if (kind === "r" && !resizes) continue;
    if (kind === "r") { const [cols, rows] = data as [number, number]; engine!.resize(cols, rows); await frame(); } else await engine!.write(data as string);
  }
  await frame(); await frame();
}

interface Timing { ms: number; bytes: number; frames: number; p50: number; p95: number; max: number; slow: number; blockedMs: number; parsedMs: number }
/** frame gaps while `run` runs, and how long the main thread could not answer a message (sampled, for browsers without long tasks) */
async function timed(run: () => Promise<number>): Promise<Timing> {
  const stamps: number[] = [];
  let running = true;
  const tick = (at: number): void => { stamps.push(at); if (running) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  let blockedMs = 0, beat = performance.now();
  // a timer every 25 ms costs nothing itself; one that comes over 50 ms late found the main thread taken
  const pulse = setInterval(() => {
    const now = performance.now();
    blockedMs += Math.max(0, now - beat - 25 - 50);
    beat = now;
  }, 25);
  await frame();
  const start = performance.now();
  const bytes = await run();
  const parsedMs = performance.now() - start;
  await frame(); await frame();
  const ms = performance.now() - start;
  running = false;
  clearInterval(pulse);
  const gaps = stamps.slice(1).map((at, index) => at - stamps[index]!).sort((a, b) => a - b);
  const at = (share: number): number => gaps[Math.min(gaps.length - 1, Math.floor(share * gaps.length))] ?? Number.NaN;
  return { ms, bytes, frames: gaps.length, p50: at(0.5), p95: at(0.95), max: gaps.at(-1) ?? Number.NaN, slow: gaps.filter((gap) => gap > 34).length, blockedMs, parsedMs };
}

/** the recording as a network delivers it: 16 KB frames, at most 256 KB not yet parsed, as Ovis's flow control allows */
async function flood(name: string): Promise<Timing> {
  const recording = await recordingOf(name);
  const chunks: string[] = [];
  for (const [, kind, data] of recording.events.slice(recording.live)) if (kind === "o") for (let at = 0; at < (data as string).length; at += 16384) chunks.push((data as string).slice(at, at + 16384));
  return timed(async () => {
    let bytes = 0, waiting = 0;
    let wake: (() => void) | null = null;
    const all: Promise<void>[] = [];
    for (const chunk of chunks) {
      while (waiting > 262144) await new Promise<void>((resolve) => { wake = resolve; });
      waiting += chunk.length; bytes += chunk.length;
      all.push(engine!.write(chunk).then(() => { waiting -= chunk.length; wake?.(); wake = null; }));
      await new Promise<void>((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); resolve(); }; channel.port2.postMessage(0); });
    }
    await Promise.all(all);
    return bytes;
  });
}

/** the recording at the speed it was recorded, its first `most` ms */
async function live(name: string, most = Infinity): Promise<Timing> {
  const recording = await recordingOf(name);
  const first = recording.events[recording.live]?.[0] ?? 0;
  const events = recording.events.slice(recording.live).filter(([ms]) => ms - first < most);
  return timed(async () => {
    const start = performance.now();
    let bytes = 0;
    for (const [ms, kind, data] of events) {
      const wait = ms - first - (performance.now() - start);
      if (wait > 1) await new Promise((resolve) => setTimeout(resolve, wait));
      if (kind === "o") { bytes += (data as string).length; void engine!.write(data as string); }
    }
    await engine!.write("");
    return bytes;
  });
}

/** `count` terminals side by side, each fed the live recording a little later than the last: a screen of agents at work */
async function panes(name: EngineName, count: number, options: EngineOptions, recording: string, most: number): Promise<Timing & { renderers: string }> {
  engine?.dispose();
  const canvas = document.querySelector<HTMLElement>(".pane-canvas")!;
  const events = (await recordingOf(recording)).events.filter(([, kind]) => kind === "o");
  const columns = Math.ceil(Math.sqrt(count));
  canvas.replaceChildren(...Array.from({ length: count }, (_, at) => {
    const frame = document.createElement("div"), own = document.createElement("div");
    frame.className = "pane-frame"; frame.append(own);
    frame.style.cssText = `position:absolute;overflow:hidden;width:${100 / columns}%;height:${100 / Math.ceil(count / columns)}%;left:${at % columns * 100 / columns}%;top:${Math.floor(at / columns) * 100 / Math.ceil(count / columns)}%`;
    return frame;
  }));
  const engines: Engine[] = [];
  for (const frame of canvas.children) engines.push(await openEngine(name, frame.firstElementChild as HTMLElement, options));
  for (const one of engines) await one.write("");
  await new Promise((resolve) => setTimeout(resolve, 500));
  const first = events[0]![0];
  const timing = await timed(async () => {
    let bytes = 0;
    const start = performance.now();
    await Promise.all(engines.map(async (one, at) => {
      for (const [ms, , data] of events) {
        if (ms - first > most) break;
        const wait = ms - first + at * 7 - (performance.now() - start);
        if (wait > 1) await new Promise((resolve) => setTimeout(resolve, wait));
        bytes += (data as string).length; void one.write(data as string);
      }
    }));
    return bytes;
  });
  return { ...timing, renderers: [...new Set(engines.map((one) => one.renderer()))].join(",") };
}

const trial = {
  panes,
  box: () => { const { x, y, width, height } = engine!.screen(); return { x, y, width, height }; },
  gpu: gpuName, open, replay, flood, live, links, sent, frame, recordingOf,
  engine: () => engine!,
  write: (data: string) => engine!.write(data),
  dump: (whole = false): Dump => { const { term } = engine!; return dump(engine!.rows(), term.cols, term.rows, (term.buffer.active as { type?: string }).type ?? "", whole); },
  /** the screen's rows as text (with history: `whole`); `logical` joins the rows of a wrapped line */
  text: (whole = false, logical = false): string[] => {
    const rows = engine!.rows();
    const lines: string[] = [];
    for (let y = whole ? 0 : rows.baseY; y < rows.length; y++) {
      const line = rows.getLine(y);
      const text = line?.translateToString(!(logical && rows.getLine(y + 1)?.isWrapped)) ?? "";
      if (logical && line?.isWrapped && lines.length > 0) lines[lines.length - 1] += text; else lines.push(text);
    }
    return lines;
  },
  secret: (): string | null => createSecretScreen(engine!.term as never, () => true).read("pane"),
  shell: () => new FakeShell(engine!),
};
export type Trial = typeof trial;
declare global { interface Window { trial: Trial } }
window.trial = trial;
// a cell is measured from the font, so the faces are in before the first terminal opens
void Promise.all(["13px 'JetBrains Mono Web'", "bold 13px 'JetBrains Mono Web'", "13px 'Ovis Powerline'"].map((font) => document.fonts.load(font, "W\ue0b0")))
  .then(() => { document.documentElement.dataset["ready"] = ""; });
