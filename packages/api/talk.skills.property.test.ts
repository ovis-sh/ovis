import { expect, it, setSystemTime, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { type Ink, OpenCode, type Row, rowOf, type View } from "../agents/opencode/mentions.fixture.ts";
import { cells } from "../agents/screen.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { State } from "./runtime.ts";
import { pane } from "./talk.fixture.ts";

const recording = (name: string): string => readFileSync(join(import.meta.dir, "../agents/opencode/recordings", `${name}.ansi`), "utf8");
/** The rows of a box so wide that a recording has, with their colours. */
const boxed = (screen: string, width: number): string[] => screen.split("\n").filter((row) => /^ *┃/.test(Bun.stripANSI(row))).map((row) => { const all = cells(row), from = all.findIndex(({ char }) => char === "┃"); return seen(all.slice(from, from + width).map(({ char, color, back, bold }) => ({ char, color: color.slice(5), back: back.slice(5), bold }))); });
/** No sign can be seen of what a blank is written in. */
const seen = (row: readonly Omit<Ink, "wide">[]): string => row.map(({ char, color, back, bold }) => char === " " ? ` ${back}` : [char, color, back, bold].join(" ")).join("\n");
const RECORDED: Row[] = [{ name: "effect", kind: "skill", about: "Apply effect" }, { name: "effect-two", kind: "skill", about: "Apply effect-two" }, { name: "effect.ts" }];

it("knows from its recordings how OpenCode 2 draws its list behind an @, and what it has taken from there", () => {
  for (const [name, width, then] of [
    ["2.0.32-mention-120", 75, []], ["2.0.32-mention-120-second", 75, ["down"]], ["2.0.32-mention-120-taken", 75, ["tab"]], ["2.0.32-mention-120-again", 75, ["tab", "@effect", "tab"]],
    ["2.0.32-mention-38", 38, []], ["2.0.32-mention-38-third", 38, ["down", "down"]], ["2.0.32-mention-38-taken", 38, ["tab"]],
  ] as const) {
    // a small terminal has less beside it
    const program = new OpenCode({ columns: width + (width < 40 ? 2 : 4), rows: 24, look: "2.0.32" }, RECORDED), all = boxed(recording(name), width);
    for (const input of ["@effect", ...then]) {
      if (input.startsWith("@")) program.paste(input); else program.key(input);
      program.screen();
    }
    const { list, line } = program.box();
    expect([name, ...all.slice(0, list.length)]).toEqual([name, ...list.map(seen)]);
    expect([name, ...all.slice(list.length + 1, list.length + 1 + line.length)]).toEqual([name, ...line.map(seen)]);
  }
  // its later design, by its list of commands
  const later = recording("2.4.3-slash").split("\n").filter((row) => /\/(?:models|effort) /.test(Bun.stripANSI(row))).join("\n"), commands = [["/models      ", "Switch model"], ["/effort      ", "Switch model variant"]] as const;
  expect(boxed(later, 115)).toEqual(commands.map(([words, about], at) => seen(rowOf(115, "2.4.3", { words, about }, at === 0))));
});

/** No time passes in it but what it waits, and that is soon over. */
async function inNoTime<T>(act: () => Promise<T>): Promise<T> {
  let now = 1_790_000_000_000;
  using _ = spyOn(Bun, "sleep").mockImplementation(async (ms) => { setSystemTime(now += 30 * Number(ms)); });
  setSystemTime(now);
  try { return await act(); } finally { setSystemTime(); }
}

/** Something else that comes up: what the terminal shows from then on in place of OpenCode, and what the runtime says; or what somebody does there. Null where that changes nothing just then. */
type Other = (program: OpenCode) => { screen?: string; state?: Partial<State> } | null;
/** What comes of a message to OpenCode 2 whose list has these rows, and whose folders the skills `known`. `behind`: by so many looks what it draws is late. `other`: from which look on, once something was typed, it may come up, `late` only right after that look. `after`: how many inputs went in once it could be seen; null where it never came. */
async function sends(text: string, view: View, rows: readonly Row[], { files = [], known = skillsOf(rows), behind = 0, other }: { files?: readonly string[]; known?: string[]; behind?: number; other?: { at: number; late: boolean; does: Other } } = {}) {
  const program = new OpenCode(view, rows, files), drawn: string[] = [];
  let done = 0, looks = 0, since: number | null = null, instead: ReturnType<Other> = null;
  const takes = (): void => { for (; done < at.typed.length; done++) { const input = at.typed[done]!; if (instead?.screen !== undefined) continue; if ("text" in input) program.paste(input.text); else if ("key" in input) program.key(input.key); } };
  const at = pane("opencode", () => {
    takes();
    if (instead && program.sent.length === 0) since ??= at.typed.length;
    drawn.push(program.screen());
    if (!other || instead || at.typed.length === 0 || program.sent.length > 0 || ++looks < other.at) return instead?.screen ?? drawn[Math.max(0, drawn.length - 1 - behind)]!;
    instead = other.does(program);
    if (!instead || other.late) return drawn.at(-1)!;
    since = at.typed.length;
    return instead.screen ?? program.screen();
  }, () => { takes(); return instead?.state ?? (program.sent.length > 0 ? { status: "working", mark: "2" } : {}); });
  // what lies in the folders of this PC is another matter: ../agents/opencode/commands.property.test.ts
  using _ = spyOn(agentOf("opencode")!, "commands").mockImplementation(async () => [{ name: "review", about: "Review the changes" }, ...known.map((name) => ({ name, about: "", sign: "@" as const, inside: true as const }))]);
  const { request: _request, place: _place, ...result } = await inNoTime(() => at.talk.message("p", { request: crypto.randomUUID(), text, files: [...files], conversation: null })) as { request: string; place?: unknown; result: string; noEnter?: true };
  takes();
  return { result, sent: program.sent.map(({ folded: _folded, text, ...taken }) => ({ text: flat(text), ...taken })), whole: program.sent.flatMap(({ text, folded }) => folded ? [] : [rowsOf(text)]), typed: at.typed.map((input) => "key" in input ? input.key : "text" in input ? `"${input.text}"` : "?"), after: since === null ? null : at.typed.length - since };
}
const flat = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim();
/** Row by row, with each blank but those at an end: behind a skill it puts one itself. */
const rowsOf = (text: string): string => text.normalize("NFC").replace(/ +$/gm, "").trimEnd();
const skillsOf = (rows: readonly Row[]): string[] => rows.flatMap(({ name, kind }) => kind === "skill" ? [name] : []);
/** Which of these skills a text names, each once, as their folders spell them. */
const named = (text: string, known: readonly string[]): string[] => [...new Set(Array.from(text.matchAll(/(?<!\S)@(\S+)/g), ([, name = ""]) => name))].flatMap((name) => known.find((one) => one.normalize("NFC") === name) ?? []);

const PLAIN = ["Fix the login", "hi", "환불 버튼을 누르면", "ログイン画面を直して", "Look at this:", "1", "(see below)", "and then", "@src/a.ts", "ask @nobody", "mail me@effect.dev", "/review", "[Pasted ~4 lines]", "a\tb"];
/** So many of these letters: OpenCode has a sign for more than 150 in a row, and for more than two rows. */
const long = (letters: number): string => "환불되는 문제가 있어요. Fix it. ".repeat(30).slice(0, letters).trim();
const words = fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...PLAIN) }, { weight: 1, arbitrary: fc.integer({ min: 100, max: 700 }).map(long) }, { weight: 1, arbitrary: fc.array(fc.constantFrom(...PLAIN, ""), { minLength: 3, maxLength: 9 }).map((rows) => `Now\n${rows.join("\n")}\nat last`) });
/** As a Mac keeps the name of a folder. Whoever writes it writes whole syllables. */
const DECOMPOSED = "결제-배포".normalize("NFD");
const LONG = `${"very-".repeat(12)}long`, name = fc.oneof(fc.constantFrom("effect", "effect-two", "review", "a", "skill", "배포", "Write_Tests", "3d", "verification-before-completion", LONG, DECOMPOSED), fc.stringMatching(/^[a-z\d]{1,9}(?:[-_.][a-z\d]{1,9}){0,4}$/));
const view: fc.Arbitrary<View> = fc.record({ columns: fc.integer({ min: 40, max: 160 }), rows: fc.integer({ min: 23, max: 28 }), look: fc.constantFrom("2.0.32", "2.4.3"), breaks: fc.constantFrom("blanks", "signs", "letters") });
/** What else a list may have for the letters of a name: names like it, a subagent of that very name, and files. */
const like = fc.constantFrom<((name: string) => Row)[]>((name) => ({ name, kind: "agent", about: "The same name" }), (name) => ({ name: `${name}-two`, kind: "skill" }), (name) => ({ name: `my-${name}`, kind: "skill", about: "Ends with it  skill" }), (name) => ({ name: `${name}.ts` }), (name) => ({ name: `docs/${name}` }), (name) => ({ name: `the-${name}`, kind: "reference", about: "/home/me/shop" }));
/** A message with one to three skills in it, some of them more than once, and the list for it: in any order, each row there from some look on. */
const message = fc.uniqueArray(name, { minLength: 1, maxLength: 3 }).chain((names) => fc.record({
  parts: fc.array(fc.oneof({ weight: 2, arbitrary: words }, { weight: 1, arbitrary: fc.constantFrom(...names.map((name) => `@${name.normalize("NFC")}`)) }), { maxLength: 5 }).chain((more) => { const all = [...names.map((name) => `@${name.normalize("NFC")}`), ...more]; return fc.shuffledSubarray(all, { minLength: all.length }); }),
  between: fc.constantFrom(" ", "\n", "\n\n", "  "),
  rows: fc.array(fc.tuple(fc.constantFrom(...names), like, fc.nat(3)), { maxLength: 6 }).chain((others) => {
    const all: Row[] = [...names.map((name): Row => ({ name, kind: "skill", about: "What it is for: this, and that" })), ...others.map(([name, row, after]) => ({ ...row(name), after }))];
    const each = all.filter((row, at) => all.findIndex(({ name, kind }) => name === row.name && kind === row.kind) === at);
    return fc.shuffledSubarray(each, { minLength: each.length });
  }),
})).map(({ parts, between, rows }) => ({ text: parts.join(between), rows }));

/** Pictures that go along, one of them by a path with blanks in it. */
const SHOTS = ["/home/me/shop/.ovis/0a1b2c3d-shot.png", "/home/me/My Shop/the shot.png"], files = fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: fc.subarray(SHOTS) });
const WIDE: View = { columns: 100, rows: 24, look: "2.0.32" }, NARROW: View = { columns: 40, rows: 24, look: "2.4.3" };
it("sends a message so that OpenCode 2 has each skill it names from its own list, and all other words as they are, whatever else that list has, in whatever order and however late (#3174, #1991, #2185)", async () => {
  await fc.assert(fc.asyncProperty(message, files, view, fc.nat(2), async ({ text, rows }, files, view, behind) => {
    const all = [text, ...files].join("\n"), { result, sent, whole, typed } = await sends(text, view, rows, { files, behind });
    expect([result, sent]).toEqual([{ result: "delivered" }, [{ text: flat(all), skills: named(text, skillsOf(rows)), others: [] }]]);
    expect([typed.filter((key) => key === "enter"), whole]).toEqual([["enter"], whole.map(() => rowsOf(all))]);
  }), { numRuns: 28, examples: [
    [{ text: "@effect Look at the login", rows: RECORDED }, [], WIDE, 0], [{ text: "Look at the login by @effect", rows: RECORDED }, [], NARROW, 0],
    [{ text: "Compare @effect\n@effect-two and @effect", rows: RECORDED }, [], WIDE, 0],
    // a subagent of the same name stands over it, it comes last, and what a key does is seen late
    [{ text: "Use @review", rows: [{ name: "review", kind: "agent" }, { name: "review", kind: "skill", after: 8 }] }, [], NARROW, 2],
    // the sign for one long row, with a name of one row behind it, or another one that is nearly as long
    [{ text: `@effect ${long(160)} @effect-two`, rows: RECORDED }, [], NARROW, 0], [{ text: `${long(160)} @effect ${long(110)}`, rows: RECORDED }, [], NARROW, 0],
    // it fills all the rows that the line has room for, the first of them an empty one
    [{ text: "Fix the login\n\n@effect\n\n@review\n\n@effect\n\n@effect-two", rows: [{ name: "review", kind: "skill" }, ...RECORDED] }, [], { ...NARROW, rows: 23 }, 0],
    // a row ends within the sign for three
    [{ text: "@verification-before-completion Fix\nthe\nlogin", rows: [{ name: "verification-before-completion", kind: "skill" }] }, [], { ...NARROW, breaks: "letters" }, 0],
    [{ text: "@결제-배포 한 다음", rows: [{ name: DECOMPOSED, kind: "skill" }] }, [], WIDE, 0],
    // nothing but the path of a picture is left behind it
    ...SHOTS.map((shot): [{ text: string; rows: Row[] }, string[], View, number] => [{ text: `${long(160)} @effect`, rows: RECORDED }, [shot], WIDE, 0]),
  ] });
});

const blocked = { status: "blocked", mark: "9" } as const;
const others: Record<string, Other> = {
  "a permission": () => ({ screen: recording("2.2.2-permission"), state: blocked }), "a question": () => ({ screen: recording("2.2.2-question-long"), state: blocked }), "a view over the line": () => ({ screen: recording("2.2.2-sessions") }), "a permission that is not drawn yet": () => ({ state: blocked }),
  "its shell": () => ({ screen: recording("2.2.2-shell") }), "no agent": () => ({ screen: "$ ", state: { agent: "" } }), "somebody types": (program) => { program.paste("x"); return {}; },
  // with more rows its first ones may be out of sight all the same
  "somebody takes out what went in first": (program) => { const before = program.words; program.begin(); return program.words && program.words !== before && program.box().line.length < 6 ? {} : null; },
  "somebody makes a command of it": (program) => { if (program.words === "" || program.box().line.length >= 6) return null; program.begin("/"); return {}; },
  "somebody closes the list": (program) => { if (!program.lists) return null; program.key("escape"); return {}; }, "somebody types a blank": (program) => { if (!program.lists) return null; program.paste(" "); return {}; },
  "somebody takes another row": (program) => { const before = program.words; program.key("down"); program.key("tab"); return program.words.trimEnd() === before.trimEnd() ? null : {}; },
};
it("types nothing more, and no Enter, once something else comes up while it has OpenCode 2 take a skill (#3174, #1991, #2185)", async () => {
  const other = fc.constantFrom(...Object.keys(others)), at = fc.integer({ min: 1, max: 12 });
  await fc.assert(fc.asyncProperty(message, view, other, at, fc.boolean(), async ({ text, rows }, view, other, at, late) => {
    const { result, sent, typed, after } = await sends(text, view, rows, { other: { at, late, does: others[other]! } });
    fc.pre(after !== null);
    expect([after, sent]).toEqual([0, []]);
    // a command may open a view itself: whose one is that comes up right as Enter goes in nobody can tell
    if (!text.startsWith("/") || typed.at(-1) !== "enter") expect(result.result).not.toBe("delivered");
    // while its list is open, and once it has taken the skill
  }), { numRuns: 32, examples: [
    ...[...Object.keys(others).map((other) => [other, 2] as const), ...["somebody types", "somebody takes out what went in first", "somebody makes a command of it", "a permission that is not drawn yet"].map((other) => [other, 4] as const)]
      .map(([other, at]): [{ text: string; rows: Row[] }, View, string, number, boolean] => [{ text: "Look at the login by @effect", rows: RECORDED }, WIDE, other, at, false]),
    // three rows are left of it, which begin with one of ours
    [{ text: "(see below) @verification-before-completion @effect-two and then", rows: [{ name: "verification-before-completion", kind: "skill" }, ...RECORDED] }, NARROW, "somebody takes out what went in first", 5, false],
  ] });
});

/** Lists that do not have the skill, or do not tell for certain which row it is. */
const without: Record<string, (name: string, rows: readonly Row[]) => Row[]> = {
  "no such row": (name, rows) => rows.filter((row) => row.kind !== "skill" || row.name !== name), "one that never comes": (name, rows) => rows.map((row) => row.kind === "skill" && row.name === name ? { ...row, after: Infinity } : row),
  "a reference of that name": (name, rows) => [...rows, { name, kind: "reference", about: "/home/me/shop" }], nothing: () => [],
};
it("enters nothing where the list of OpenCode 2 does not have a skill that its folders have, and says that it did not (#3174, #1991, #2185)", async () => {
  await fc.assert(fc.asyncProperty(message, view, fc.constantFrom(...Object.keys(without)), async ({ text, rows }, view, how) => {
    const [first = "", ...more] = named(text, skillsOf(rows)), lacks = more.at(-1) ?? first;
    const { result, sent, typed } = await sends(text, view, without[how]!(lacks, rows), { known: skillsOf(rows) });
    // the name stands there still, and no key went in for it
    expect([result, sent, typed.at(-1)]).toEqual([{ result: "unclear", noEnter: true }, [], `"@${how === "nothing" ? first : lacks}"`]);
  }), { numRuns: 12, examples: Object.keys(without).map((how) => [{ text: "Look at the login by @effect", rows: RECORDED }, WIDE, how]) });
});
