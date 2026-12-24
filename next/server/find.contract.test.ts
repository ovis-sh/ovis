import { expect, it } from "bun:test";
import { join } from "node:path";
import type { Find } from "../protocol/v1.ts";
import { ask } from "./ask.ts";
import { LIVE, type Live, until } from "./live.fixture.ts";

const [herdr] = LIVE;
/** `prints` runs in a pane, and what is found there is read from the screen herdr then shows. */
async function finds(live: Live, prints: string, then: string) {
  const pane = await live.open(live.root, ["sh", "-c", `stty size > size; ${prints}`]);
  await until(() => live.runtime.history(pane, 1_000), (lines) => lines.includes(then));
  const columns = Number((await Bun.file(join(live.root, "size")).text()).split(" ")[1]);
  return Object.assign(async (text: string | null, to: Find["to"] = "up", from: Find["from"] = null, wide = columns) => {
    const { at, total, behind } = await live.runtime.find!(pane, { text, to, from, columns: wide });
    const { read } = await ask(live.socket, "pane.read", { pane_id: pane, source: "visible", format: "text" }) as { read: { text: string } };
    const rows = read.text.split("\n");
    let there = at ? rows[at.start.row] ?? "" : null;
    for (let col = 0; there && col < at!.start.col; there = there.slice(1)) col += Bun.stringWidth(there[0]!);
    return { number: at?.number, total, behind, at, there, rows: rows.length };
  }, { pane });
}

// the shell shows what is typed into it too, where the word is not whole
it.skipIf(!herdr.here)("herdr 1 finds a text in all lines of a pane, the newest first, and brings it into view", async () => {
  await using live = await herdr.start();
  const find = await finds(live, "printf 'Harb%s one\\n' our; seq 1 300; printf '%0400d harb%s two\\n' 0 our; seq 301 390; printf 'harb%s three' our; exec cat", "harbour three");
  const newest = await find("harbour");
  expect(newest).toMatchObject({ number: 3, total: 3, behind: 0, there: "harbour three" });
  // in a line that takes several rows, and with some above it in view, where something may lie over the first ones
  const second = await find("harbour", "up", newest.at);
  expect(second).toMatchObject({ number: 2, there: "harbour two" });
  expect(second.behind).toBeGreaterThan(50);
  expect(second.at!.start.row).toBeGreaterThan(5);
  const oldest = await find("harbour", "up", second.at);
  expect(oldest).toMatchObject({ number: 1, there: "Harbour one" });
  expect((await find("harbour", "down", oldest.at)).number).toBe(2);
  // on from the oldest, and from what shows
  expect((await find("harbour", "up", oldest.at)).number).toBe(3);
  await find("one");
  expect((await find("harbour", "down")).number).toBe(1);
  // one of several rows is all in view, and one that stands elsewhere than its asker thinks is none
  const long = await find("0".repeat(400));
  expect(long.at!.start.row).toBeGreaterThanOrEqual(0);
  expect(long.at!.end.row).toBeLessThan(long.rows);
  expect(await find("harbour two", "up", null, 90).then(() => "found", () => "refused")).toBe("refused");
  // a capital asks for a capital
  expect(await find("Harbour")).toMatchObject({ number: 1, total: 1 });
  // what is nowhere moves nothing
  const { behind } = await find("two");
  expect(await find("nowhere")).toMatchObject({ total: 0, at: null, behind });
  expect((await find(null)).behind).toBe(0);
  // one of more rows than there are shows its beginning
  const small = await live.runtime.open(find.pane, { columns: 30, rows: 8 }, false), sizes: string[] = [];
  small.look({ screen: ({ columns, rows }) => sizes.push(`${columns}x${rows}`), print: () => {}, shown: () => {}, end: () => {} }, 0);
  await until(() => sizes.at(-1), (size) => size === "30x8");
  expect(await until(() => find("0".repeat(400), "up", null, 30).catch(() => null), Boolean)).toMatchObject({ at: { start: { row: 0 } } });
  await small.leave();
}, 30_000);

it.skipIf(!herdr.here)("herdr 1 finds a text behind wide letters, and while the program goes on printing", async () => {
  await using live = await herdr.start();
  const find = await finds(live, "yes '가나다라마바사 아자차카타파하' | head -60 | tr '\\n' ' '; echo '오래된 항구'; while :; do echo line; sleep 0.01; done", "line\n".repeat(60));
  for (let i = 0; i < 10; i++) expect(await find("항구")).toMatchObject({ number: 2, total: 2, there: "항구" });
}, 30_000);
