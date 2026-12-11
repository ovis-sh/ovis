/**
 * A real libghostty screen standing in for the pane's server side, a manual clock (the `ReadTimers` shape secretScreen.ts
 * reads) and a frame pump, for the echo predictor's tests. Bytes reach the screen only when a test writes them, so an
 * echo arrives exactly as late as the test says.
 */
import { GhosttyVt } from "../ghostty/vt.ts";
import type { ReadTimers } from "../secretScreen.ts";
import { EchoPredictor, type PredictionPatch, type PredictiveEcho, type PredictScreen } from "./predict.ts";

export function manualClock(): { timers: ReadTimers; advance(ms: number): void; now(): number } {
  let now = 0;
  let next = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    timers: {
      now: () => now,
      setTimeout: (run, ms) => { const id = ++next; pending.set(id, { at: now + ms, run }); return id; },
      clearTimeout: (id) => { pending.delete(id as number); },
    },
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        let first: [number, { at: number; run: () => void }] | null = null;
        for (const entry of pending) if (entry[1].at <= end && (first === null || entry[1].at < first[1].at)) first = entry;
        if (first === null) break;
        pending.delete(first[0]);
        now = Math.max(now, first[1].at);
        first[1].run();
      }
      now = end;
    },
    now: () => now,
  };
}

export interface Drawn {
  readonly patch: PredictionPatch;
  /** each row as the frame shows it: the server's cells with the predicted ones over them, trailing blanks cut */
  readonly rows: string[];
  readonly cursor: { x: number; y: number };
}

export interface PredictHarness {
  readonly vt: GhosttyVt;
  readonly predictor: EchoPredictor;
  readonly clock: ReturnType<typeof manualClock>;
  /** what the screen and the mount say now: the setting, a view scrolled back, a gate the mount closes */
  readonly state: { mode: PredictiveEcho; scrolledBack: boolean; closed: boolean; frames: number };
  server(bytes: string): void;
  type(data: string, predictable?: boolean): void;
  frame(): Drawn;
  /** the server's own rows, as libghostty holds them */
  screen(): string[];
  dispose(): void;
}

export async function predictHarness({ cols = 40, rows = 6, mode = "always" as PredictiveEcho } = {}): Promise<PredictHarness> {
  const vt = await GhosttyVt.create(cols, rows);
  const clock = manualClock();
  const state = { mode, scrolledBack: false, closed: false, frames: 0 };
  const cells = (y: number) => vt.rowCells(vt.history().scrollback + y);
  const screen: PredictScreen = {
    cols: () => vt.cols,
    cursor: () => state.scrolledBack ? null : vt.screenCursor(),
    cellText: (x, y) => cells(y)?.[x]?.text ?? "",
    cellWidth: (x, y) => cells(y)?.[x]?.width === 2 ? 2 : 1,
    open: () => !state.closed && !vt.alternate() && vt.cursorShown() && !vt.syncOutput(),
    mode: () => state.mode,
    requestFrame: () => { state.frames++; },
  };
  const predictor = new EchoPredictor(screen, clock.timers);
  const serverRows = (): string[][] => Array.from({ length: vt.rows }, (_, y) =>
    Array.from({ length: vt.cols }, (_, x) => cells(y)?.[x]?.text || " "));
  const text = (grid: string[][]): string[] => grid.map((row) => row.join("").trimEnd());
  return {
    vt, predictor, clock, state,
    server: (bytes) => vt.write(bytes),
    type: (data, predictable = true) => predictor.typed(data, predictable),
    frame(): Drawn {
      const patch = predictor.frame();
      const grid = serverRows();
      for (const [y, row] of patch.rows) for (const cell of row) grid[y]![cell.x] = cell.text;
      const { x, y } = vt.screenCursor();
      return { patch, rows: text(grid), cursor: patch.cursor ?? { x, y } };
    },
    screen: () => text(serverRows()),
    dispose: () => vt.dispose(),
  };
}

/** the cells a patch draws, as `x:text` strings, row by row */
export function patchCells(patch: PredictionPatch): string[] {
  return [...patch.rows].flatMap(([y, row]) => row.map((cell) => `${y}:${cell.x}:${cell.text}`));
}
