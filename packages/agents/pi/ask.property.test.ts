import { expect, test } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Asked, Choice } from "../agent.ts";
import { agentOf } from "../index.ts";
import { wrapped } from "../shown.fixture.ts";

const pi = agentOf("pi")!;

interface Ask { header: string; question: string; options: { label: string; description: string }[]; many: boolean }
interface Given { options: number[]; text: string | null }
/** How a theme marks the tab that is shown: by a background, or as "system" does, by leaving it plain and the others not. And how it draws its lines and what is chosen, and what an answer means. */
const THEMES = { dark: { on: "\x1b[48;2;33;59;73m\x1b[38;2;222;224;225m", off: "\x1b[38;2;157;165;169m", accent: "\x1b[38;2;167;152;215m" }, system: { on: "", off: "\x1b[2m", accent: "" } } as const;
type Theme = keyof typeof THEMES;
const clipped = (text: string, columns: number): string => { let kept = ""; for (const char of text) if (Bun.stringWidth(kept + char) > columns) break; else kept += char; return kept; };
const styled = (style: string, text: string): string => style && text ? `${style}${text}\x1b[0m` : text;
/** What of these rows is in sight around those that the keys are on: a sign for more stands in the place of a row, but never of one of these (view/scroll-window.ts). */
function seen(rows: readonly string[], room: number, on?: readonly [from: number, to: number]): string[] {
  if (rows.length <= room) return [...rows];
  const start = on ? Math.max(0, Math.min(on[0] - Math.floor(Math.max(0, room - on[1] + on[0]) / 2), rows.length - room)) : 0, all = rows.slice(start, start + room), isOver = start > 0, isUnder = start + room < rows.length;
  const put = (at: number, sign: string): void => { if (!on || at < on[0] - start || at >= on[1] - start) all[at] = sign; };
  if (room === 1) { if (isOver && isUnder) put(0, "↕"); else if (isOver) put(0, "↑"); return all; }
  if (isOver) put(0, "↑");
  if (isUnder) put(room - 1, "↓");
  return all;
}

/** The dialog of rpiv-ask-user-question, 2.13 to 2.16 (packages/rpiv-ask-user-question of juicesharp/rpiv-mono): what it draws, and what each key does there. */
class Rpiv {
  tab = 0; row = 0; own = ""; ticks = new Set<number>(); sent: Map<number, Given> | null = null; /** How many rows its pane has. */ high = 99;
  readonly given = new Map<number, Given>();
  constructor(readonly asks: readonly Ask[], readonly columns: number, readonly theme: Theme) {}
  /** The question that is shown, and none where it shows all answers. */
  get ask(): Ask | undefined { return this.asks[this.tab]; }
  get writes(): boolean { return this.row === this.ask?.options.length; }
  get tabs(): string { return [" ← ", ...this.asks.map(({ header }, i) => ` ${this.given.has(i) ? "■" : "□"} ${header}  `), " ✓ Submit ", " →"].join(""); }

  /** Another tab: behind the last comes the first. It begins at what that was answered with, and at a tick box behind all of these. */
  go(tab: number): void {
    const all = this.asks.length + 1;
    this.tab = (tab + all) % all;
    const was = this.given.get(this.tab), ask = this.ask;
    this.row = !was || !ask ? 0 : ask.many ? ask.options.length + 1 : was.options[0] ?? 0;
    this.ticks = new Set(ask?.many ? was?.options : []);
    this.own = was?.text ?? "";
  }
  private take(given: Given): void {
    this.given.set(this.tab, given);
    if (this.asks.length === 1) this.sent = this.given; else this.go(this.tab + 1);
  }
  key(key: string): void {
    const { ask } = this, last = ask ? ask.options.length + Number(ask.many) : 1, ticked = (): Given => ({ options: [...this.ticks].sort((a, b) => a - b), text: this.own.trim() ? this.own : null });
    if (key === "up" || key === "down") this.row = (this.row + (key === "up" ? last : 1)) % (last + 1);
    else if (this.writes) { if (key === "ctrl+u") this.own = ""; else if (key === "enter" && ask!.many) this.take(ticked()); else if (key === "enter" && this.own.trim()) this.take({ options: [], text: this.own }); }
    else if ((key === "left" || key === "right") && this.asks.length > 1) this.go(this.tab + (key === "left" ? -1 : 1));
    else if (!ask) { if (key === "enter") this.sent = this.row === 0 ? this.given : new Map(); }
    else if (ask.many && this.row < ask.options.length && (key === "space" || key === "enter")) { if (!this.ticks.delete(this.row)) this.ticks.add(this.row); this.given.set(this.tab, ticked()); }
    else if (key === "enter") this.take(ask.many ? ticked() : { options: [this.row], text: null });
  }
  type(text: string): void { if (this.writes) this.own += text; }

  get screen(): string { return this.drawn().rows.join("\n"); }
  /** Whether some of it has no room there. */
  get isCut(): boolean { return this.drawn().isCut; }
  private drawn(): { rows: string[]; isCut: boolean } {
    const { ask, columns, row } = this, { on, off, accent } = THEMES[this.theme], rule = styled(accent, "─".repeat(columns)), at = (i: number): string => i === row ? "❯" : " ", several = this.asks.length > 1;
    // the row of tabs ends where the pane does, and nothing says so
    let room = columns;
    const part = (style: string, text: string): string => { const kept = clipped(text, room); room = kept === text ? room - Bun.stringWidth(text) : 0; return styled(style, kept); };
    const tabs = several ? [[part("", " ← "), ...this.asks.flatMap(({ header }, i) => [part(i === this.tab ? on : off, ` ${this.given.has(i) ? "■" : "□"} ${header} `), part("", " ")]), part(ask ? off : on, " ✓ Submit "), part("", " →")].join(""), ""] : [];
    const said = (text: string): string[] => text.split("\n").flatMap((line) => wrapped(line, columns - 2)).map((line) => ` ${line}`.trimEnd()), hint = (text: string): string => ` ${Bun.stringWidth(text) > columns - 2 ? `${clipped(text, columns - 3)}…` : text}`;
    const fits = (head: string[], items: string[][], foot: string[], scrolls: boolean): { rows: string[]; isCut: boolean } => {
      const top = [rule, ...tabs, ""], high = Math.min(this.high, Math.max(12, Math.floor(this.high * 0.7))), begins = items.slice(0, row).flat().length, focus = ask && [begins, begins + items[row]!.length] as const, free = high - top.length - head.length - foot.length;
      // answers without tick boxes scroll by themselves where three rows are left for them. In a lower pane all between the lines does, and what is asked too
      const body = scrolls && free > 3 ? seen(items.flat(), free - 1, focus) : items.flat(), all = [...top, ...head, ...body, "", ...foot], isCut = body.length < items.flat().length;
      if (all.length <= high) return { rows: [...all, ""], isCut };
      const pinned = free >= 3 ? head.length : 0, left = Math.max(0, high - top.length - pinned - foot.length), before = head.length - pinned;
      return { rows: [...top, ...head.slice(0, pinned), ...left > 0 ? seen([...head.slice(pinned), ...body, ""], left, focus && [focus[0] + before, focus[1] + before]) : [], ...foot].slice(0, high), isCut: true };
    };
    if (!ask) {
      const missing = this.asks.flatMap(({ header }, i) => this.given.has(i) ? [] : [header]), told = [...this.given].sort(([a], [b]) => a - b).map(([i, { options, text }]) => [...said(` ● ${this.asks[i]!.header}`), ...said(`   → ${[...options.map((one) => this.asks[i]!.options[one]!.label), ...text === null ? [] : [text]].join(", ")}`)].flat());
      return fits([` ${styled(accent, "Review your answers")}`, ""], told, [rule, "", hint(missing.length > 0 ? `⚠ Answer remaining questions before submitting: ${missing.join(", ")}` : "Ready to submit your answers?"), `${at(0)} 1. Submit answers`, `${at(1)} 2. Cancel`, hint("Enter to select · ↑/↓ to navigate · n to add a note · Esc to cancel")], false);
    }
    const { options, many } = ask, was = this.given.get(this.tab), n = options.length, box = (ticked: boolean): string => many ? `[${ticked ? "✔" : " "}] ` : "", wide = columns - (many ? 9 : 5);
    /** A name in as many rows as it needs, in the colour of what is chosen where it is. An answer with a tick box has that on its name and its pointer alone. */
    const named = (i: number, ticked: boolean, words: string, isChosen: boolean): string[] => words.split("\n").flatMap((line) => wrapped(line, wide)).map((line, j) => {
      const before = j === 0 ? `${at(i)} ${i + 1}. ${box(ticked)}` : " ".repeat(many ? 9 : 5), isOn = isChosen || i === row;
      return !many || (isOn && i === n) || j > 0 ? styled(isOn ? accent : "", before + line) : `${styled(isOn ? accent : "", `${at(i)} `)}${i + 1}. ${styled(ticked ? accent : off, `[${ticked ? "✔" : " "}]`)} ${styled(isOn ? accent : "", line)}`;
    });
    const items = options.map(({ label, description }, i) => [
      ...many ? named(i, this.ticks.has(i), Bun.stringWidth(label) > wide ? `${clipped(label, wide - 1)}…` : label, false) : named(i, false, `${label}${was?.options[0] === i ? " ✔" : ""}`, was?.options[0] === i),
      ...description ? wrapped(description, wide).map((line) => (many ? "  " : "     ") + styled(off, line)) : [],
    ]), isOwn = !many && was?.text != null && was.text === this.own;
    const keys = ["Enter to select", "↑/↓ to navigate", ...many ? ["Space to toggle"] : [], ...this.writes ? [] : ["n to add notes"], ...several ? ["Tab to switch questions"] : [], "Esc to cancel", "Ctrl+] to collapse", ...this.writes ? ["Shift+Enter for newline", "Ctrl+U to clear"] : []];
    // a sign that nobody sees stands where one writes
    return fits([...several ? [] : [`  ${ask.header}`, ""], ...said(ask.question), ""], [...items, named(n, this.own !== "", this.writes ? `${this.own}\xa0` : `${this.own || "Type something."}${isOwn ? " ✔" : ""}`, isOwn), ...many ? [[`${at(n + 1)} ${this.tab < this.asks.length - 1 ? "Next" : "Submit"}`]] : []], [rule, "", hint(keys.join(" · "))], !many);
  }
}

const words = (most: number, least = 1): fc.Arbitrary<string> => fc.array(fc.string({ unit: fc.constantFrom("a", "e", "r", "7", "한"), minLength: 1, maxLength: 8 }).map((word) => `x${word}`), { minLength: least, maxLength: most }).map((all) => all.join(" "));
const header = fc.oneof({ weight: 4, arbitrary: words(2) }, { weight: 1, arbitrary: fc.constantFrom("Dev → prod", "A→B", "← back") }), label = fc.oneof({ weight: 4, arbitrary: words(2) }, { weight: 1, arbitrary: words(12, 7) });
/** What an agent may write that reads like the rows of answers, or like what stands around them. */
const row = fc.tuple(fc.constantFrom("", " ", "  "), fc.constantFrom("1. xa", "1. [ ] xa", "2. xa", "2. [ ] xa", "3. Type something.", "3. [ ] Type something.", "Next", "Submit", "❯ 1. xa", "□ xa", "↑", "────────")).map(([before, text]) => before + text);
const ask: fc.Arbitrary<Ask> = fc.record({ header, question: fc.tuple(fc.oneof({ weight: 5, arbitrary: words(14) }, { weight: 1, arbitrary: words(70, 40) }), fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: fc.array(row, { minLength: 1, maxLength: 4 }) })).map(([text, rows]) => [`${text}?`, ...rows].join("\n")), many: fc.boolean(), options: fc.uniqueArray(fc.record({ label, description: fc.oneof({ weight: 2, arbitrary: fc.constant("") }, { weight: 2, arbitrary: words(12) }, { weight: 1, arbitrary: row.map((text) => text.trim()) }) }), { selector: ({ label }) => label, minLength: 2, maxLength: 4 }) });
/** What somebody does at a card: goes back, or answers with one of these or in own words. Before that somebody may have made the pane lower, passed over a question at the PC, moved the pointer, or begun words of their own there. */
interface Step { skips: boolean; high: number; moved: number; typed: string; back: boolean; picks: number[]; own: string | null }
const step: fc.Arbitrary<Step> = fc.record({ skips: fc.nat({ max: 4 }).map((n) => n === 0), high: fc.oneof(fc.constant(99), fc.integer({ min: 14, max: 40 })), moved: fc.oneof(fc.constant(0), fc.nat({ max: 5 })), typed: fc.constantFrom("", "", "yy", "\nyy", "\n\nbut yy"), back: fc.boolean(), picks: fc.uniqueArray(fc.nat({ max: 3 }), { minLength: 1, maxLength: 3 }), own: fc.option(fc.oneof(words(3), words(16, 8)), { nil: null, freq: 2 }) });
const flat = (text: string): string => text.replace(/\s+/g, " ").trim(), letters = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");

test("of several questions that rpiv asks each says which one it is, what it was answered with and how to go back, what a low pane leaves out is told as missing, and in the end each has the answer that was given last (#1714, #NEW)", () => {
  fc.assert(fc.property(fc.array(ask, { minLength: 1, maxLength: 4 }), fc.array(step, { maxLength: 9 }), fc.integer({ min: 44, max: 130 }), fc.constantFrom<Theme>("dark", "system"), (asks, steps, columns, theme) => {
    const app = new Rpiv(asks, columns, theme), last = new Map<number, Given>(), several = asks.length > 1, isWhole = Bun.stringWidth(app.tabs) <= columns;
    // after these somebody answers whatever is asked, up to the end
    for (const { skips, high, moved, typed, back, picks, own } of [...steps, ...Array.from({ length: asks.length + 1 }, () => ({ skips: false, high: 99, moved: 0, typed: "", back: false, picks: [0], own: null }))]) {
      if (app.sent) break;
      app.high = high;
      if (skips && app.ask) app.key("right");
      for (let i = 0; i < moved; i++) app.key("down");
      if (typed && app.writes && !app.ask!.many) {
        app.type(typed);
        // what somebody writes at the PC stays theirs, also in another row than the words from here
        const over = last.get(app.tab), all = app.own.split("\n");
        for (const text of ["xa", ...all.length > 1 && all[0] ? [all[0]] : []]) expect(pi.press!(app.screen, { options: [], text, ...over && { over: { options: [], text: over.text } } })).toBeNull();
        app.own = over?.text ?? "";
      }
      let card = pi.question!(app.screen) as Asked | null;
      if (!card) { expect(app.isCut).toBe(true); app.high = 99; card = pi.question!(app.screen) as Asked | null; }
      const at = app.tab, now = app.ask, was = last.get(at), /** Nobody can tell then whether the words there are the answer. */ writes = app.writes;
      expect(card).not.toBeNull();
      if (now) {
        const whole = flat(now.question), told = flat(card!.text), isPart = card!.cut === true && app.isCut && told.startsWith("…");
        expect([card!.many, card!.options.length, card!.cut, isPart ? whole.endsWith(told.slice(1).trim()) : told]).toEqual([now.many, now.options.length, isPart || undefined, isPart || whole]);
        // without colours nobody can tell the rest of a name from what it means, but one that has a tick
        for (const [i, { label, detail }] of card!.options.entries()) {
          const { label: name, description } = now.options[i]!, isLong = Bun.stringWidth(name) > columns - 9;
          if (now.many && isLong) expect([label.endsWith("…"), name.startsWith(label.slice(0, -1))]).toEqual([true, true]);
          else expect(theme === "dark" || !isLong || was?.options[0] === i ? [label, flat(detail ?? "")] : [letters(label + (detail ?? ""))]).toEqual(theme === "dark" || !isLong || was?.options[0] === i ? [name, description] : [letters(name + description)]);
        }
        expect(card!.given).toEqual(was && (was.options.length > 0 || !writes) ? { options: was.options.map((one) => String(one + 1)), text: writes ? null : was.text } : undefined);
      } else {
        const missing = asks.filter((_, i) => !last.has(i)).map(({ header }) => header), says = `⚠ Answer remaining questions before submitting: ${missing.join(", ")}`, about = card!.about ?? "", isPart = about.split("\n").includes("…");
        const told = [...last].flatMap(([i, { options, text }]) => [asks[i]!.header, ...options.map((one) => asks[i]!.options[one]!.label), text ?? ""]);
        // each answer that goes is there, or it says that there are more
        expect([card!.sends, card!.options.length, isPart]).toEqual([true, 1, app.isCut]);
        if (!isPart) expect(told.filter((words) => !letters(about).includes(letters(words)))).toEqual([]);
        expect(about.split("\n").at(-1)!.startsWith("⚠")).toBe(missing.length > 0);
        if (missing.length > 0 && Bun.stringWidth(says) <= columns - 2) expect(about).toEndWith(says);
      }
      // where the pane has no room for all the tabs nobody can count them
      if (!isWhole) expect(card!.place).toBeUndefined();
      else expect([card!.place, card!.topic, card!.back]).toEqual(several ? [now && `${at + 1}/${asks.length}`, now?.header, at > 0 && !writes ? "left" : undefined] : [undefined, undefined, undefined]);
      if (back && card!.back) { app.key(card!.back); expect(app.tab).toBe(at - 1); continue; }
      const options = !now ? [0] : now.many ? [...new Set(picks.map((one) => one % now.options.length))].sort((a, b) => a - b) : own === null ? [picks[0]! % now.options.length] : [], text = now && !now.many ? own : null;
      const choice: Choice = { options: options.map((one) => String(one + 1)), text, ...was && { over: { options: was.options.map((one) => String(one + 1)), text: was.text } } };
      let isOver = false;
      for (let presses = 0; presses < 40 && !isOver; presses++) {
        let press = pi.press!(app.screen, choice);
        // on the way to another row something else may go out of sight
        if (!press) { expect(app.isCut).toBe(true); app.high = 99; press = pi.press!(app.screen, choice); }
        expect(press).not.toBeNull();
        if ("text" in press!) app.type(press.text); else { app.key(press!.key); isOver = press!.last === true; }
      }
      if (now) last.set(at, { options, text });
    }
    expect([...app.sent ?? []].sort(([a], [b]) => a - b)).toEqual([...last].sort(([a], [b]) => a - b));
  }), { examples: [
    [["Cache", "Queue", "Store"].map((header) => ({ header, question: `Which ${header.toLowerCase()}?`, many: false, options: [{ label: "Redis", description: "In memory" }, { label: "Postgres", description: "" }] })), [
      { back: false, picks: [1], own: null }, { back: true, picks: [0], own: null }, { back: false, picks: [0], own: "neither" }, { back: true, picks: [0], own: null }, { back: false, picks: [0], own: "both" },
    ].map((step) => ({ skips: false, high: 99, moved: 0, typed: "", ...step })), 100, "dark"],
    // all answers in a pane of 24 rows, own words of two rows with the way back to them, and a name with an arrow
    [["Database", "Dev → prod", "Backups", "Delete old"].map((header) => ({ header, question: `${header}?`, many: false, options: [{ label: "Keep", description: "" }, { label: "Delete all of them", description: "" }] })), [
      { high: 24, back: false, picks: [1], own: null }, { high: 24, back: false, picks: [0], own: "neither, please use the server that we rented last week" }, { high: 24, back: true, picks: [0], own: null }, { high: 24, back: false, picks: [0], own: "both" }, { high: 24, back: false, picks: [1], own: null }, { high: 24, back: false, picks: [1], own: null }, { high: 24, back: false, picks: [0], own: null },
    ].map((step) => ({ skips: false, moved: 0, typed: "", ...step })), 46, "dark"],
    [[{ header: "Orders", question: `This deletes all orders before 2026 for good. ${Array.from({ length: 75 }, (_, i) => `w${i}`).join(" ")} Go on?`, many: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }], [{ skips: false, high: 24, moved: 0, typed: "", back: false, picks: [1], own: null }], 80, "dark"],
    // a name of two rows was chosen, where no colour tells it from what it means
    [["Keep", "Drop"].map((header) => ({ header, question: `${header}?`, many: false, options: [{ label: "Keep the old orders in an archive table for now", description: "They stay readable." }, { label: "No", description: "" }] })), [{ back: false, picks: [0], own: null }, { back: true, picks: [0], own: null }].map((step) => ({ skips: false, high: 99, moved: 0, typed: "", ...step })), 44, "system"],
    // what is asked and what is said of an answer read like answers
    [[{ header: "Order", question: "Which one?\n  1. Drop it\n  2. Keep it", many: true, options: [{ label: "Keep it", description: "2. [ ] Drop it" }, { label: "Drop it", description: "1. [ ] Keep it" }] }], [{ skips: false, high: 99, moved: 0, typed: "", back: false, picks: [1], own: null }], 80, "dark"],
    [[{ header: "Order", question: "Which one?\n  1. Drop it\n  2. Keep it", many: false, options: [{ label: "Keep it", description: "" }, { label: "Drop it", description: "" }] }], [{ skips: false, high: 99, moved: 1, typed: "", back: false, picks: [0], own: null }], 80, "dark"],
    [[{ header: "Order", question: "Which one?\n 1. Keep it", many: false, options: [{ label: "Keep it", description: "" }, { label: "Drop it", description: Array.from({ length: 12 }, (_, i) => `w${i} goes`).join(" ") }, { label: "Ask me again before you drop anything of it", description: "Later" }] }], [{ skips: false, high: 19, moved: 1, typed: "", back: false, picks: [0], own: null }], 44, "dark"],
    [["Old", "New"].map((header) => ({ header, question: " First look at it.\n\nWhich one?", many: false, options: [{ label: "Keep it", description: "" }, { label: "Drop it", description: "" }] })), [], 80, "dark"],
    // somebody at the PC adds a row to words that were given before
    [[{ header: "Order", question: "Which one?", many: false, options: [{ label: "Old", description: "" }, { label: "New", description: "" }] }, { header: "Next", question: "And then?", many: false, options: [{ label: "Stop", description: "" }, { label: "Go on", description: "" }] }], [
      { moved: 0, typed: "", back: false, own: "both" }, { moved: 0, typed: "", back: true, own: null }, { moved: 2, typed: "\nyy", back: false, own: "neither" },
    ].map((step) => ({ skips: false, high: 99, picks: [0], ...step })), 80, "dark"],
  ] });
});
