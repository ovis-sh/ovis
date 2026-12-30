import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";

const unsaid = (terminal: string): string | null => agentOf("omp")!.unsaid?.(terminal) ?? null, recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8")).split("\n").map((row) => row.trimEnd()).join("\n").trimEnd();
/** Words in rows of so many columns. */
const rows = (words: string, columns: number): string[] => words.split(" ").reduce<string[]>((all, word) => all.length > 0 && Bun.stringWidth(`${all.at(-1)} ${word}`) <= columns ? all.with(-1, `${all.at(-1)} ${word}`) : [...all, word], []);

/** What an omp says under its head as it starts, and what stands in its line; `box` is what it draws around that. */
interface Fresh { columns: number; version: string; tip: string | null; scope: string | null; news: string | null; newer: string | null; began: string | null; draft: string[]; box: boolean }
/** Its screen as omp draws it, with `said` under all that, before its line. */
function screen({ columns, version, tip, scope, news, newer, began, draft, box }: Fresh, said: readonly string[] = []): string {
  const indent = (row: string, by = 0): string => " ".repeat(Math.max(0, Math.floor((columns - 31) / 2) + by)) + row, rule = "─".repeat(columns), [first = "", ...more] = draft;
  const logo = ["████████████", "   ██  ██       ▄▀▀▄ █▀▄▀▄ █▀▀▄", "   ██  ██       ▀▄▄▀ █ █ █ █▄▄▀", "   ▒▒  ██                  █", `       ██       v${version}`].map((row) => indent(row));
  const hint = [...tip === null ? [] : rows(`Tip: ${tip}`, Math.min(71, columns - 2))], wide = Math.max(0, ...hint.map((row) => Bun.stringWidth(row)));
  const parts = [
    hint.map((row) => " ".repeat(Math.max(1, Math.floor((columns - wide) / 2))) + row), scope === null ? [] : rows(`Model scope: ${scope}`, columns - 2).map((row) => ` ${row}`),
    news === null ? [] : [rule, " What's New", "", ` ${news}`, "", rule], newer === null ? [] : [rule, " Update Available", ...rows(`New version ${newer} is available. Run: omp update`, columns - 2).map((row) => ` ${row}`), rule],
    began === null ? [] : [` ${began} New session started`], said,
  ].filter((part) => part.length > 0);
  const status = `${box ? "╭── " : " "}π > ⬢ stub > 📁 ~/proj ▶`, line = [`${status.padEnd(columns - 1, "─")}${box ? "╮" : "─"}`, ...box ? [...draft.slice(0, -1).map((row) => `│  ${row}`.padEnd(columns - 1) + "│"), `╰─ ${draft.at(-1) ?? ""}`.padEnd(columns - 2) + "─╯"] : [`╰─ ${first}`.trimEnd(), ...more.map((row) => `   ${row}`.trimEnd())]];
  return ["", ...logo, "", ...parts.flatMap((part) => [...part, ""]), ...line].join("\n");
}

const word = fc.constantFrom("say", "drive", "the", "cart", "`/login`", "again", "—", "부엌", "10%", "v2.0.1"), words = fc.array(word, { minLength: 1, maxLength: 24 }).map((all) => all.join(" ")), or = <Value>(value: fc.Arbitrary<Value>): fc.Arbitrary<Value | null> => fc.option(value);
const number = fc.tuple(fc.integer({ min: 17, max: 20 }), fc.nat(20), fc.nat(9)).map((parts) => parts.join("."));
const fresh: fc.Arbitrary<Fresh> = fc.record({ columns: fc.integer({ min: 46, max: 180 }), version: number, tip: or(words), scope: or(words), news: or(words), newer: or(number), began: or(fc.constantFrom("✔", "[ok]", "\uf00c")), draft: fc.array(words.map((all) => all.slice(0, 30).trim()), { maxLength: 4 }), box: fc.boolean() });
/** What comes on the screen with the first thing that somebody does there: their words, what it runs, that it works, and the name it gives the conversation at the right. */
const done = fc.oneof(words.map((all) => [` ${all}`]), words.map((all) => ["╭─── step 1 ───╮", `│   ${all}`, "╰─── read · ⏱ 6ms/5m ───╯"]), fc.constant([" ⡿ Working… (⎋ to interrupt)"]), fc.constant([" Error: No API key found"]), fc.constant([`${" ".repeat(40)}Shop work`]));

const DRAWN: Fresh = { columns: 119, version: "18.14.0", tip: "Use /tan to fork the current conversation into a background agent", scope: null, news: null, newer: "19.9.0", began: null, draft: [], box: false };
test("an omp is new for as long as nothing stands between its own words and its line, in every width and with every tip, and only from its last head on (#618, #7955)", () => {
  // the screens below are drawn as omp draws them
  expect(screen(DRAWN).split("\n").map((row) => row.replace(/─.*/, "─")).join("\n")).toBe(`\n${recorded("18.14.0-start.ansi").split("\n").map((row) => row.replace(/⇧⇥ to change thinking effort$/, "").replace(/─.*/, "─").trimEnd()).join("\n")}`);
  fc.assert(fc.property(fresh, fc.option(done), fc.option(fc.tuple(fresh, done)), (now, does, before) => {
    // another omp may have run there before
    const above = before ? `${screen(...before)}\n$ omp` : "$ omp", own = screen(now, does ?? []);
    expect(unsaid(`${above}\n${own}`)).toBe(does ? null : own.slice(own.indexOf(`       ██       v`) - Math.max(0, Math.floor((now.columns - 31) / 2))));
  }), { examples: [[DRAWN, null, null], [DRAWN, [" please do 60 steps"], null], [{ ...DRAWN, began: "✔" }, null, [DRAWN, [" please do 60 steps"]]]] });
  for (const name of ["18.14.0-start.ansi", "19.4.5-start.ansi", "18.14.0-draft.ansi"]) expect([name, unsaid(recorded(name)) !== null]).toEqual([name, true]);
  for (const name of ["19.4.5-commands-drawn.txt", "19.4.5-proposal.ansi", "19.4.5-queued.ansi", "18.8.7-context.ansi"]) expect([name, unsaid(recorded(name))]).toEqual([name, null]);
});

/** The shapes of its line, by its setting `composer.shape`, with `line` in it as a terminal is told it; the status has `π` in the colour of what is only a hint. */
const SHAPES: Readonly<Record<string, (line: string, hint: string, columns: number) => string[]>> = {
  band: (line, hint) => [` ${hint}π\x1b[0m > ⬢ stub > 📁 ~/proj ▶──10%────`, `╰─ ${line}`],
  box: (line, hint, columns) => [`╭── ${hint}π\x1b[0m > ⬢ stub ▶─10%${"─".repeat(20)}╮`, `╰─ ${line}${" ".repeat(columns)}─╯`],
  claude: (line, hint, columns) => ["─".repeat(columns), `❯ ${line}`, "─".repeat(columns), ` ${hint}π\x1b[0m · ⬢ stub · 📁 ~/proj · ◫ 5.8%/131K`],
  pi: (line, hint, columns) => ["─".repeat(columns), line, "─".repeat(columns), ` ${hint}π\x1b[0m · ⬢ stub · 📁 ~/proj · ◫ 5.8%/131K`],
  borderless: (line, hint) => [`❯ ${line}`, ` ${hint}π\x1b[0m · ⬢ stub · 📁 ~/proj · ◫ 5.8%/131K`],
  field: (line, hint, columns) => [`▐ ${line}${" ".repeat(columns)}▌`, "", ` ${hint}π\x1b[0m · ⬢ stub · 📁 ~/proj · ◫ 5.8%/131K`],
};
const color = fc.oneof(fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255)).map((rgb) => `38;2;${rgb.join(";")}`), fc.integer({ min: 16, max: 255 }).map((n) => `38;5;${n}`));
const suggestion = (screen: string): string | null => agentOf("omp")!.suggestion?.(screen) ?? null;

test("what omp proposes to say next is told whole, and nothing that somebody typed, in each shape of its line and by any theme (#3697, #3714)", () => {
  const told = words.map((all) => all.slice(0, 40).trim()).filter((all) => /[\p{L}\p{N}]/u.test(all));
  // the one that was recorded
  const real = readFileSync(new URL("recordings/19.4.5-proposal.ansi", import.meta.url), "utf8");
  expect([suggestion(real), suggestion(real.replace("╰─ Understood:", "╰─ Understood…")), suggestion(real.replace("╰─ Understood:", "╰─ Queueing ➤"))]).toEqual(["Understood:", null, null]);
  fc.assert(fc.property(fc.constantFrom(...Object.keys(SHAPES)), told, color, color, fc.integer({ min: 46, max: 160 }), fc.constantFrom("proposed", "typed", "named", "begun", "cut", "hint", "empty"), fc.constantFrom("", "▏", "\x1b[7m \x1b[0m"), (shape, text, faint, other, columns, how, cursor) => {
    fc.pre(faint !== other);
    const hint = `\x1b[${faint}m`, own = `\x1b[${other}m`, line = {
      // omp may draw its cursor itself
      proposed: `${cursor}${hint}${text}\x1b[0m`, typed: `${own}${text}\x1b[0m`, begun: `${own}${text}\x1b[0m${hint}el\x1b[0m`, cut: `${cursor}${hint}${text}…\x1b[0m`, empty: cursor,
      // a model that somebody names is bold, and may have the colour of a hint
      named: `${hint}\x1b[1m◆ ${text}\x1b[0m`, hint: `${" ".repeat(20)}${own}⇧⇥\x1b[0m ${hint}\x1b[3mto change thinking effort\x1b[0m`,
    }[how];
    expect(suggestion([" Done: the tests pass.", "", ...SHAPES[shape]!(line, hint, columns)].join("\n"))).toBe(how === "proposed" ? text : null);
  }), { examples: [["band", "open the PR", "38;2;141;148;163", "38;2;229;229;231", 119, "proposed", ""], ["claude", "open the PR", "38;5;242", "38;5;254", 119, "typed", ""], ["pi", "| continue", "38;2;95;102;115", "38;2;229;229;231", 119, "proposed", ""]] });
});
