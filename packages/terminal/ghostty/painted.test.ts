import { expect, test } from "bun:test";
import { clearTail, readPaint, screenText } from "./painted.ts";
import { ghosttyRows } from "./screenRows.ts";
import { GhosttyVt } from "./vt.ts";

const OVER = "\x1b[?1049h";
const rowsOf = (vt: GhosttyVt): string[] => { const all = ghosttyRows(vt); return Array.from({ length: all.length }, (_, row) => all.getLine(row)!.translateToString().trimEnd()); };
async function terminal(cols: number, rows: number): Promise<GhosttyVt> {
  const vt = await GhosttyVt.create(cols, rows);
  vt.setScrollback(10_000_000);
  return vt;
}
/** The screen as herdr-core paints it: each row for itself, though two may be one line. `above`: with the old lines first, as for one who comes. */
function paintOf(vt: GhosttyVt, above = false): string {
  const all = rowsOf(vt), { baseY, cursorX, cursorY } = ghosttyRows(vt), old = above && baseY > 0 ? `${all.slice(0, baseY).join("\r\n")}\x1b[0m\r\n${"\n".repeat(vt.rows)}` : "";
  return `\x18\x1b[!p\x1b[H\x1b[2J${old}\x1b[H\x1b[2J\x1b[H${all.slice(baseY).join("\r\n").trimEnd()}\x1b[${cursorY + 1};${cursorX + 1}H`;
}
/** Another size, as openTerminal does it. */
async function turn(vt: GhosttyVt, paint: string, cols: number, rows: number): Promise<void> {
  const painted = await readPaint(new TextEncoder().encode(paint), cols, rows);
  vt.resize(cols, rows, 8, 16);
  if (screenText(ghosttyRows(vt), rows) !== painted.text) {
    clearTail(vt, painted, (rows) => vt.resize(cols, rows, 8, 16));
    vt.write(paint);
  }
  expect(screenText(ghosttyRows(vt), rows)).toBe(painted.text);
}

const LINES = {
  "short lines": (i: number) => `#${i}#`,
  "lines of a few rows": (i: number) => `#${i}# ${"the quick brown fox jumps over the lazy dog ".repeat(i % 6)}end`,
  "wide letters and empty lines": (i: number) => i % 4 ? `#${i}# ${"한글로 된 긴 줄이 접힙니다 ".repeat(i % 5)}` : "",
  "rows with blanks up to the edge": (i: number) => `#${i}#`.padEnd(90),
};
for (const [what, line] of Object.entries(LINES)) test(`a terminal that is given other sizes has each of its lines once and in order: ${what}`, async () => {
  const runtime = await terminal(90, 30), letters = (vt: GhosttyVt): string => rowsOf(vt).join("").replace(/\s/g, "");
  runtime.write(`${Array.from({ length: 150 }, (_, i) => line(i + 1)).join("\r\n")}\r\n$ `);
  const viewer = await terminal(90, 30);
  viewer.write(paintOf(runtime, true));
  for (const [cols, rows] of [[53, 37], [200, 120], [40, 12], [118, 35], [90, 30]] as const) {
    runtime.resize(cols, rows, 8, 16);
    await turn(viewer, paintOf(runtime), cols, rows);
    expect(letters(viewer)).toBe(letters(runtime));
    for (const vt of [runtime, viewer]) vt.write(`printed at ${cols}\r\n$ `);
  }
  runtime.dispose();
  viewer.dispose();
});

test("a full-screen program that is given another size leaves the lines under it", async () => {
  const runtime = await terminal(90, 30), all = Array.from({ length: 80 }, (_, i) => `#${i + 1}#`);
  runtime.write(`${all.join("\r\n")}\r\n$ `);
  const viewer = await terminal(90, 30), program = `${OVER}\x1b[H\x1b[2Jan editor`;
  viewer.write(paintOf(runtime, true) + program);
  runtime.resize(120, 50, 8, 16);
  await turn(viewer, paintOf(runtime) + program, 120, 50);
  expect(viewer.alternate()).toBe(true);
  viewer.write("\x1b[?1049l");
  expect(rowsOf(viewer).filter((row) => row.startsWith("#"))).toEqual(all);
  runtime.dispose();
  viewer.dispose();
});

test("what the old lines do not reach is painted as it is", async () => {
  const viewer = await terminal(40, 10);
  viewer.write("one\r\ntwo");
  await turn(viewer, "\x1b[H\x1b[2Jsomething else\r\nthat is longer than all that stood there", 60, 12);
  expect(rowsOf(viewer).join(" ").trim()).toBe("something else that is longer than all that stood there");
  viewer.dispose();
});
