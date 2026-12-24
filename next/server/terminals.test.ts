import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";
import type { Grid, Terminal } from "./terminal.ts";
import { AGAIN, Terminals } from "./terminals.ts";
import { Turns } from "./turns.ts";

const folder = mkdtempSync(join(tmpdir(), "ovis-sizes-")), file = join(folder, "sizes.json");
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

/** A runtime with the pane "p", which is up from the `up`th opening on, and the sizes it was asked to open that in. */
function scripted(up = 1) {
  const opened: (Grid | null)[] = [];
  const terminal: Terminal = { look(reader) { reader.screen({ columns: 80, rows: 24 }); reader.shown(); return { read() {}, leave() {} }; }, type: async () => {}, size() {}, leave: async () => {} };
  const runtime = {
    kind: "herdr", watched: async () => false, read: async () => ({ panes: [{ id: "p" }] }),
    async open(pane: string, grid: Grid | null) { if (pane !== "p" || opened.push(grid) < up) throw new Error("not there"); return terminal; },
  } as unknown as Runtime;
  return { opened, terminals: new Terminals(runtime, new Turns(), undefined, file) };
}
function look(terminals: Terminals, pane: string, viewer: string, columns: number) {
  const seen = { closed: undefined as number | undefined, words: "" };
  const wired = terminals.connect(pane, new URLSearchParams({ viewer, columns: String(columns), rows: "30", fit: "always" }), true)!;
  wired.bind({ send(message) { if (typeof message === "string") seen.words += message; }, close(code) { seen.closed = code; } });
  return Object.assign(seen, { leave: () => wired.close(1000) });
}

it("opens a terminal whatever the file of the sizes says, and a pane whatever its name", async () => {
  for (const text of ["", "null", '{"p":5}', '{"p":[{}]}', '{"p":[null]}']) {
    rmSync(folder, { recursive: true, force: true });
    await Bun.write(file, text);
    const { terminals } = scripted(), one = look(terminals, "p", "pc", 90);
    await until(() => one.words.includes('"shown"'));
    for (const name of ["constructor", "__proto__"]) {
      const none = look(terminals, name, "pc", 90);
      await until(() => none.closed !== undefined);
    }
    one.leave();
  }
});

it("knows who had the size also when its runtime comes up later, and when all have gone as this server ended", async () => {
  await Bun.write(file, "");
  const first = scripted(), narrow = look(first.terminals, "p", "phone", 50);
  await until(() => narrow.words.includes('"shown"'));
  const wide = look(first.terminals, "p", "pc", 90);
  await until(() => readFileSync(file, "utf8").includes("pc"));
  const kept = readFileSync(file, "utf8");
  first.terminals.stop();
  for (const one of [narrow, wide]) one.leave();

  const { opened, terminals } = scripted(2), early = look(terminals, "p", "phone", 50);
  await until(() => early.closed === AGAIN);
  const again = look(terminals, "p", "phone", 50);
  await until(() => again.words.includes('"shown"'));
  expect(opened).toEqual([{ columns: 90, rows: 30 }, { columns: 90, rows: 30 }]);
  // by now what those who left had changed would be written
  await until(() => readFileSync(file, "utf8") !== "");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(kept));
  again.leave();
});
