import { deepEqual } from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Ways } from "./ways.ts";
import { see, until } from "./ways.ts";

/** What herdr and herdr-core sent for a scene, and what the runtime itself said the screen shows at its end. */
interface Recording { size: { cols: number; rows: number }; screen: string; events: ([ms: number, kind: "o", data: string] | [ms: number, kind: "r", size: [number, number]])[] }

const FOLDER = join(import.meta.dirname, "recordings");
/**
 * The rows that are not what the runtime says the screen shows, from the last one up. herdr-core says a line that takes
 * several rows as one, and as many lines as there are rows, so that the first of them can be out of sight.
 */
function differ(rows: string[], lines: string[], core: boolean): { shown: string; said: string }[] {
  const left = [...rows], wrong: { shown: string; said: string }[] = [];
  for (const line of [...lines].reverse()) {
    const said = line.trimEnd();
    let shown = left.pop()?.trimEnd() ?? "";
    while (core && shown.length < said.length && left.length > 0) {
      const row = left.pop()!;
      // a letter of two columns that finds no room at the end of a row leaves a blank there
      shown = `${said.endsWith(row + shown) ? row : row.replace(/ $/, "")}${shown}`.trimEnd();
    }
    const above = core && left.length === 0;
    if (shown !== said && !(above && said.endsWith(shown))) wrong.push({ shown, said });
    if (above) return wrong;
  }
  return [...wrong, ...left.filter((row) => row.trim()).map((shown) => ({ shown, said: "" }))];
}

/** The lines of a text down to its last word. How many rows a picture takes hangs on the letters of the device. */
const linesOf = (text: string, pictures: boolean): string[] => text.normalize("NFC").trimEnd().split("\n").filter((line) => !pictures || line.trim());

/** Real output of both runtimes, in the size of a phone and of a PC: the screen has to show what the runtime says it does. */
export const RECORDED_WAYS: Ways = Object.fromEntries(readdirSync(FOLDER).map((file) => [`recorded: ${file.replace(".json.gz", "")}`, {
  // wide enough for every column whatever the letters measure: what is folded shows in place of these rows
  size: file.includes("phone") ? { width: 480, height: 844 } : { width: 1440, height: 900 },
  walk: async ({ page, pc, pcs, open }) => {
    const { size: { cols, rows }, screen, events } = JSON.parse(gunzipSync(await Bun.file(join(FOLDER, file)).bytes()).toString()) as Recording, herdr1 = file.includes("herdr1");
    // on a PC with herdr-core the old lines and the pictures are kept here
    const [terminal, address] = herdr1 ? [pc.terminal("pay"), "/next/pane/pay/terminal"] : [pcs.get("mini")!.terminal("flag"), "/next/pc/mini/pane/flag/terminal"];
    terminal.grid = { columns: cols, rows };
    // another size meanwhile is a whole new screen for who looks, and no output: only the last one counts
    const output = events.flatMap(([, kind, data]) => kind === "o" ? [data] : []);
    await open(address);
    await see(page.locator("section.terminal .ghostty-text"));
    for (const part of output) terminal.print(part);
    const pictures = file.startsWith("pictures"), said = linesOf(herdr1 ? screen.replace("हिन्दी", "हि  ") : screen, pictures);
    const wrong = async () => {
      const shown = await page.locator("section.terminal .ghostty-text .ghostty-row").allTextContents();
      // it has another size until the first word of the PC
      return shown.length !== rows ? [{ shown: `${shown.length} rows`, said: `${rows} rows` }] : differ(linesOf(shown.join("\n"), pictures), said, !herdr1);
    };
    await until(async () => (await wrong()).length === 0).catch(() => {});
    deepEqual(await wrong(), []);
  },
} satisfies Ways[string]]));
