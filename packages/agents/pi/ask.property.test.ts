import { expect, test } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Asked, Choice } from "../agent.ts";
import { agentOf } from "../index.ts";
import { wrapped } from "../shown.fixture.ts";

const pi = agentOf("pi")!;

interface Ask { header: string; question: string; options: { label: string; description: string }[]; many: boolean }
interface Given { options: number[]; text: string | null }
/** How a theme marks the tab that is shown: by a background, or as "system" does, by leaving it plain and the others not. */
const THEMES = { dark: ["\x1b[48;2;33;59;73m\x1b[38;2;222;224;225m", "\x1b[38;2;157;165;169m"], system: ["", "\x1b[2m"] } as const;
type Theme = keyof typeof THEMES;
const clipped = (text: string, columns: number): string => { let kept = ""; for (const char of text) if (Bun.stringWidth(kept + char) > columns) break; else kept += char; return kept; };

/** The dialog of rpiv-ask-user-question, 2.13 to 2.16 (packages/rpiv-ask-user-question of juicesharp/rpiv-mono): what it draws, and what each key does there. */
class Rpiv {
  tab = 0; row = 0; own = ""; ticks = new Set<number>(); sent: Map<number, Given> | null = null;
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

  get screen(): string {
    const { ask, columns, row } = this, [on, off] = THEMES[this.theme], rule = "─".repeat(columns), at = (i: number): string => i === row ? "❯" : " ", several = this.asks.length > 1;
    // the row of tabs ends where the pane does, and nothing says so
    let room = columns;
    const part = (style: string, text: string): string => { const kept = clipped(text, room); room = kept === text ? room - Bun.stringWidth(text) : 0; return `${style}${kept}${style && "\x1b[0m"}`; };
    const tabs = several ? [[part("", " ← "), ...this.asks.flatMap(({ header }, i) => [part(i === this.tab ? on : off, ` ${this.given.has(i) ? "■" : "□"} ${header} `), part("", " ")]), part(ask ? off : on, " ✓ Submit "), part("", " →")].join(""), ""] : [];
    const said = (text: string): string[] => wrapped(text, columns - 2).map((line) => ` ${line}`), hint = (text: string): string => ` ${Bun.stringWidth(text) > columns - 2 ? `${clipped(text, columns - 3)}…` : text}`;
    if (!ask) {
      const missing = this.asks.flatMap(({ header }, i) => this.given.has(i) ? [] : [header]), told = [...this.given].sort(([a], [b]) => a - b).flatMap(([i, { options, text }]) => [`  ● ${this.asks[i]!.header}`, `    → ${[...options.map((one) => this.asks[i]!.options[one]!.label), ...text === null ? [] : [text]].join(", ")}`]);
      return [rule, ...tabs, "", " Review your answers", "", ...told, "", rule, "", hint(missing.length > 0 ? `⚠ Answer remaining questions before submitting: ${missing.join(", ")}` : "Ready to submit your answers?"), `${at(0)} 1. Submit answers`, `${at(1)} 2. Cancel`, hint("Enter to select · ↑/↓ to navigate · n to add a note · Esc to cancel"), ""].join("\n");
    }
    const { options, many } = ask, was = this.given.get(this.tab), n = options.length, box = (ticked: boolean): string => many ? `[${ticked ? "✔" : " "}] ` : "";
    const other = this.writes ? this.own : `${this.own || "Type something."}${!many && was?.text != null && was.text === this.own ? " ✔" : ""}`;
    const rows = options.flatMap(({ label, description }, i) => [
      ...many ? [`${at(i)} ${i + 1}. ${box(this.ticks.has(i))}${label}`] : wrapped(`${label}${was?.options[0] === i ? " ✔" : ""}`, columns - 5).map((line, j) => (j === 0 ? `${at(i)} ${i + 1}. ` : "     ") + line),
      ...description ? wrapped(description, columns - 9).map((line) => (many ? "  " : "     ") + line) : [],
    ]);
    const keys = ["Enter to select", "↑/↓ to navigate", ...many ? ["Space to toggle"] : [], ...this.writes ? [] : ["n to add notes"], ...several ? ["Tab to switch questions"] : [], "Esc to cancel", "Ctrl+] to collapse", ...this.writes ? ["Shift+Enter for newline", "Ctrl+U to clear"] : []];
    return [rule, ...tabs, "", ...several ? [] : [`  ${ask.header}`, ""], ...said(ask.question), "", ...rows, `${at(n)} ${n + 1}. ${box(this.own !== "")}${other}`, ...many ? [`${at(n + 1)} ${this.tab < this.asks.length - 1 ? "Next" : "Submit"}`] : [], "", rule, "", hint(keys.join(" · ")), ""].join("\n");
  }
}

const words = (most: number): fc.Arbitrary<string> => fc.array(fc.string({ unit: fc.constantFrom("a", "e", "r", "7", "한"), minLength: 1, maxLength: 8 }).map((word) => `x${word}`), { minLength: 1, maxLength: most }).map((all) => all.join(" "));
const ask: fc.Arbitrary<Ask> = fc.record({ header: words(2), question: words(14).map((text) => `${text}?`), many: fc.boolean(), options: fc.uniqueArray(fc.record({ label: words(2), description: fc.oneof(fc.constant(""), words(12)) }), { selector: ({ label }) => label, minLength: 2, maxLength: 4 }) });
/** What somebody does at a card: goes back, or answers with one of these or in own words. Before that somebody may have passed over a question at the PC, moved the pointer, or begun words of their own there. */
interface Step { skips: boolean; moved: number; typed: string; back: boolean; picks: number[]; own: string | null }
const step: fc.Arbitrary<Step> = fc.record({ skips: fc.nat({ max: 4 }).map((n) => n === 0), moved: fc.oneof(fc.constant(0), fc.nat({ max: 5 })), typed: fc.constantFrom("", "", "yy"), back: fc.boolean(), picks: fc.uniqueArray(fc.nat({ max: 3 }), { minLength: 1, maxLength: 3 }), own: fc.option(words(3), { nil: null, freq: 2 }) });

test("of several questions that rpiv asks each says which one it is, what it was answered with and how to go back, and in the end each has the answer that was given last (#1714)", () => {
  fc.assert(fc.property(fc.array(ask, { minLength: 1, maxLength: 4 }), fc.array(step, { maxLength: 9 }), fc.integer({ min: 44, max: 130 }), fc.constantFrom<Theme>("dark", "system"), (asks, steps, columns, theme) => {
    const app = new Rpiv(asks, columns, theme), last = new Map<number, Given>(), several = asks.length > 1, isWhole = Bun.stringWidth(app.tabs) <= columns;
    // after these somebody answers whatever is asked, up to the end
    for (const { skips, moved, typed, back, picks, own } of [...steps, ...Array.from({ length: asks.length + 1 }, () => ({ skips: false, moved: 0, typed: "", back: false, picks: [0], own: null }))]) {
      if (app.sent) break;
      if (skips && app.ask) app.key("right");
      for (let i = 0; i < moved; i++) app.key("down");
      if (typed && app.writes && !app.ask!.many) {
        app.type(typed);
        // what somebody writes at the PC stays theirs
        expect(pi.press!(app.screen, { options: [], text: "xa", ...last.has(app.tab) && { over: { options: [], text: last.get(app.tab)!.text } } })).toBeNull();
        app.own = last.get(app.tab)?.text ?? "";
      }
      const card = pi.question!(app.screen) as Asked | null, at = app.tab, now = app.ask, was = last.get(at), /** Nobody can tell then whether the words there are the answer. */ writes = app.writes;
      expect(card).not.toBeNull();
      if (now) {
        expect([card!.text.replace(/\s+/g, " "), card!.many, card!.options.map(({ label }) => label)]).toEqual([now.question, now.many, now.options.map(({ label }) => label)]);
        expect(card!.given).toEqual(was && (was.options.length > 0 || !writes) ? { options: was.options.map((one) => String(one + 1)), text: writes ? null : was.text } : undefined);
      } else {
        const missing = asks.filter((_, i) => !last.has(i)).map(({ header }) => header), says = `⚠ Answer remaining questions before submitting: ${missing.join(", ")}`;
        expect([card!.sends, card!.options.length, asks.filter(({ header }, i) => last.has(i) && !card!.about!.includes(header))]).toEqual([true, 1, []]);
        expect(card!.about!.split("\n").at(-1)!.startsWith("⚠")).toBe(missing.length > 0);
        if (missing.length > 0 && Bun.stringWidth(says) <= columns - 2) expect(card!.about).toEndWith(says);
      }
      // where the pane has no room for all the tabs nobody can count them
      if (!isWhole) expect(card!.place).toBeUndefined();
      else expect([card!.place, card!.topic, card!.back]).toEqual(several ? [now && `${at + 1}/${asks.length}`, now?.header, at > 0 && !writes ? "left" : undefined] : [undefined, undefined, undefined]);
      if (back && card!.back) { app.key(card!.back); expect(app.tab).toBe(at - 1); continue; }
      const options = !now ? [0] : now.many ? [...new Set(picks.map((one) => one % now.options.length))].sort((a, b) => a - b) : own === null ? [picks[0]! % now.options.length] : [], text = now && !now.many ? own : null;
      const choice: Choice = { options: options.map((one) => String(one + 1)), text, ...was && { over: { options: was.options.map((one) => String(one + 1)), text: was.text } } };
      let isOver = false;
      for (let presses = 0; presses < 40 && !isOver; presses++) {
        const press = pi.press!(app.screen, choice);
        expect(press).not.toBeNull();
        if ("text" in press!) app.type(press.text); else { app.key(press!.key); isOver = press!.last === true; }
      }
      if (now) last.set(at, { options, text });
    }
    expect([...app.sent ?? []].sort(([a], [b]) => a - b)).toEqual([...last].sort(([a], [b]) => a - b));
  }), { examples: [[["Cache", "Queue", "Store"].map((header) => ({ header, question: `Which ${header.toLowerCase()}?`, many: false, options: [{ label: "Redis", description: "In memory" }, { label: "Postgres", description: "" }] })), [
    { back: false, picks: [1], own: null }, { back: true, picks: [0], own: null }, { back: false, picks: [0], own: "neither" }, { back: true, picks: [0], own: null }, { back: false, picks: [0], own: "both" },
  ].map((step) => ({ skips: false, moved: 0, typed: "", ...step })), 100, "dark"]] });
});
