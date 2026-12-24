import { equal } from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Ways } from "./ways.ts";
import { see, until } from "./ways.ts";

/** What herdr and herdr-core sent for a scene, and what the runtime itself said the screen shows at its end. */
interface Recording { size: { cols: number; rows: number }; screen: string; events: ([ms: number, kind: "o", data: string] | [ms: number, kind: "r", size: [number, number]])[] }

const FOLDER = join(import.meta.dirname, "recordings");
/**
 * What is compared is every letter in its order: herdr-core says a line that takes two rows as one. Of the Hindi word
 * herdr 1 sends only the first syllable to whoever is attached.
 */
const letters = (text: string, herdr1: boolean): string => text.normalize("NFC").replace(/\s+/g, "").replace(herdr1 ? "हिन्दी" : "", herdr1 ? "हि" : "");

/** Real output of both runtimes, in the size of a phone and of a PC: the screen has to show what the runtime says it does. */
export const RECORDED_WAYS: Ways = Object.fromEntries(readdirSync(FOLDER).map((file) => [`recorded: ${file.replace(".json.gz", "")}`, {
  size: file.includes("phone") ? { width: 390, height: 844 } : { width: 1440, height: 900 },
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
    const all = letters(screen, herdr1);
    const shown = async (): Promise<string> => letters((await page.locator("section.terminal .ghostty-text .ghostty-row").allTextContents()).join(""), herdr1).slice(-all.length);
    // the runtime tells as many lines as the screen has rows; where they take more than one each, the last of them are in sight
    const wanted = (text: string): string => file.startsWith("wrap-desktop-core") ? all.slice(-Math.max(text.length, all.length / 4)) : all;
    await until(async () => { const text = await shown(); return text === wanted(text); }).catch(() => {});
    const text = await shown();
    equal(text, wanted(text));
  },
} satisfies Ways[string]]));
