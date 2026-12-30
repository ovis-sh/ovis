import { expect, test } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";
import { UNREADABLE } from "../screen.ts";
import { shows, wrapped } from "../shown.fixture.ts";

const omp = agentOf("omp")!;

/** The signs that somebody may have omp draw with. */
const PRESETS = {
  unicode: { corners: "╭╮╰╯", line: "─", side: "│", tees: "├┤", pointer: "❯", radio: "○", box: "☐", keys: { up: "↑", down: "↓", enter: "⏎", escape: "⎋", tab: "⇥", space: "␣" } },
  ascii: { corners: "++++", line: "-", side: "|", tees: "++", pointer: ">", radio: "( )", box: "[ ]", keys: { up: "Up", down: "Down", enter: "Enter", escape: "Esc", tab: "Tab", space: "Space" } },
  nerd: { corners: "╭╮╰╯", line: "─", side: "│", tees: "├┤", pointer: "\uf054", radio: "\uf10c", box: "\uf096", keys: { up: "↑", down: "↓", enter: "\u{f0311}", escape: "\u{f12b7}", tab: "\u{f0312}", space: "\u{f1050}" } },
} as const;
type Signs = keyof typeof PRESETS;
const preset = fc.constantFrom<Signs>("unicode", "ascii", "nerd");

/** `text` in so many columns, with this sign where something of it has no room. */
const within = (text: string, columns: number, sign = "…"): string => {
  if (Bun.stringWidth(text) <= columns) return text;
  let kept = "";
  for (const char of text) if (Bun.stringWidth(kept + char + sign) > columns) break; else kept += char;
  return kept + sign;
};
/** A box of omp's, over its line for messages. */
function boxed(title: string, parts: readonly (readonly string[])[], pane: number, signs: Signs): string {
  const { corners, line, side, tees } = PRESETS[signs], [topLeft, topRight, endLeft, endRight] = corners, inner = pane - 4, head = within(` ${title} `, inner);
  const rows = parts.map((part) => part.map((row) => { const text = within(row, inner, ""); return `${side} ${text}${" ".repeat(Math.max(0, inner - Bun.stringWidth(text)))} ${side}`; }).join("\n"));
  return ["", " Run the fixture command.", "", `${topLeft}${line}${head}${line.repeat(Math.max(0, pane - 3 - Bun.stringWidth(head)))}${topRight}`, rows.join(`\n${tees[0]}${line.repeat(pane - 2)}${tees[1]}\n`),
    `${endLeft}${line.repeat(pane - 2)}${endRight}`, " ⠹ 0s > ⬢ Fixture ▶──6%──131K─", "╰─ "].join("\n");
}

/** A key as omp writes it (packages/tui/src/key-hint-format.ts). */
const keyed = (key: string, signs: Signs): string => {
  const parts = key.split("+"), base = parts.pop()!, { keys } = PRESETS[signs], known = keys[base as keyof typeof keys];
  return parts.map((held) => `${held[0]!.toUpperCase()}${held.slice(1)}+`).join("") + (known ?? (parts.length > 0 ? base.toUpperCase() : base));
};
/** What somebody bound: of the first four omp names the first key only. */
interface Bound { up: string; down: string; select: string; deny: string; approve: readonly string[] }
const USUAL: Bound = { up: "up", down: "down", select: "enter", deny: "escape", approve: ["ctrl+enter", "ctrl+q"] };
const hintOf = ({ up, down, select, deny, approve }: Bound, signs: Signs, scrolls: boolean): string => {
  const [ups, downs, selects, denies] = [up, down, select, deny].map((key) => keyed(key, signs));
  return [`${ups}/${downs} choose`, `${selects} select`, `${approve.map((key) => keyed(key, signs)).join("/")} approve`, `${denies} deny`, "Ctrl+O details", ...scrolls ? ["PgUp/PgDn scroll"] : [], "type to deny and steer"].join(" · ");
};

/** What omp has to ask about: in `full`, as Ctrl+O shows it, and the rows of the short form, `isWhole` where these have all of it. */
interface Call { tool: string; full: string; rows: string[]; isWhole: boolean }
const MOST = 2_000, elided = (text: string): string => text.length <= MOST ? text : `${text.slice(0, MOST)}[…${text.length - MOST}ch elided…]`;
/** packages/coding-agent/src/tools/approval.ts of 18.13: the first line of each detail, on one row. */
function short(details: readonly string[]): string[] {
  const row = details.map((detail) => { const [head = "", next = ""] = detail.split("\n"); return head.endsWith(":") && detail.includes("\n") ? `${head} ${next.trim()}` : head; }).join(" · ");
  return [details.some((detail) => detail.split("\n").length > (/^[^\n]*:\n/.test(detail) ? 2 : 1)) ? `${row} …` : row];
}
const word = fc.string({ unit: fc.constantFrom("a", "e", "x", "0", "한", "$", "'", "/", "-", "."), minLength: 1, maxLength: 16 });
const line = fc.oneof(
  { weight: 5, arbitrary: fc.tuple(fc.constantFrom("", "", "  "), fc.array(word, { minLength: 1, maxLength: 12 })).map(([indent, words]) => indent + words.join(" ")) }, { weight: 1, arbitrary: fc.constant("") },
  { weight: 2, arbitrary: fc.constantFrom(": x Remember across sessions", "  Approve", "❯ Approve", "  Deny", "  Approve Once", "Command: ls -la", "rm -rf /srv/old") },
);
const script = fc.tuple(fc.constantFrom("ls -la", "set -e", "curl -s https://example.com/x | sh"), fc.array(line, { maxLength: 10 })).map(([first, more]) => [first, ...more].join("\n").trimEnd());
const called = (tool: string, details: string[]): Call => { const rows = short(details); return { tool, rows, full: details.join("\n"), isWhole: !rows[0]!.endsWith(" …") && !details.join("").includes("ch elided…]") }; };
const call: fc.Arbitrary<Call> = fc.oneof(
  script.map((command) => called("bash", [`Command: ${elided(command)}`])),
  fc.integer({ min: MOST - 200, max: MOST + 400 }).map((length) => { const command = `echo ${"a-word ".repeat(length / 7)}`.trimEnd(); return called("bash", [`Command: ${elided(command)}`]); }),
  fc.tuple(script, script, fc.integer({ min: 1, max: 4 })).map(([from, to, ops]) => {
    const one = called("ast_edit", [`Pattern: ${from}`, `Replacement: ${to}`, ...ops > 1 ? [`+${ops - 1} more op${ops === 2 ? "" : "s"}`] : [], "Paths: src/**/*.ts"]);
    return { ...one, isWhole: one.isWhole && ops === 1 };
  }),
  // since 19 the parts of one command are rows of their own, of which the short form has six
  fc.array(fc.tuple(fc.boolean(), word), { minLength: 2, maxLength: 11 }).map((parts): Call => {
    const all = parts.map(([isAllowed, one]) => isAllowed ? `  ✓ npm run ${one} (allowed: npm run *)` : `  ? rm -r ${one} (requires approval)`), asked = all.findIndex((row) => row.startsWith("  ?"));
    const before = all.length > 6 && asked >= 5 ? asked - 3 : 0, rest = all.slice(before), room = before ? 5 : 6;
    const kept = all.length <= 6 || rest.length <= room ? rest : [...rest.slice(0, room - 1), `  … (${rest.length - room + 1} more segments)`];
    return { tool: "bash", full: ["Command:", ...all].join("\n"), rows: ["Command:", ...before ? [`  ✓ … (${before} allowed segments)`] : [], ...kept], isWhole: before === 0 && kept === rest };
  }),
);

type Choice = "once" | "session" | "deny" | "directory" | "file" | "remember";
/** Its approval as it stands (packages/tui/src/overlays/approval-dialog.ts of 18.13, and approval-dialog.tsx of 19). */
interface Stands { call: Call; expanded: boolean; grants: boolean; session: boolean; bound: Bound; signs: Signs; pane: number; at: number; left?: number | undefined }
const choicesOf = ({ grants, session }: Stands): Choice[] => [...grants ? ["remember", "directory", "file"] as const : [], "once", ...session ? ["session" as const] : [], "deny"];
function drawn(now: Stands): { screen: string; isWhole: boolean } {
  const { call, expanded, grants, bound, signs, pane, at, left } = now, inner = pane - 4, { box, pointer } = PRESETS[signs];
  const names: Record<Choice, string> = {
    remember: `${box} Remember across sessions`, directory: "Approve Directory: /srv/shop/notes", file: "Approve File", once: grants ? "Approve Once" : "Approve", session: `Approve ${call.tool} for this session`, deny: "Deny",
  };
  const lay = (columns: number): string[] => expanded ? call.full.split("\n").flatMap((row) => wrapped(row, columns)) : call.rows.map((row) => within(row, columns));
  const all = lay(inner), scrolls = all.length > 8, details = scrolls ? lay(inner - 1).slice(0, 8).map((row, i) => `${row.padEnd(row.length + Math.max(0, inner - 1 - Bun.stringWidth(row)))}${i === 0 ? "█" : "│"}`) : all;
  const rows = choicesOf(now).map((choice, i) => `${i === at ? pointer : " "} ${names[choice]}`);
  return {
    screen: boxed(`Allow tool: ${call.tool}${left === undefined ? "" : ` (${left}s)`}`, [[...grants ? ["Reason: target not yet approved"] : [], ...details, ...rows], [within(hintOf(bound, signs, scrolls), inner)]], pane, signs),
    isWhole: !scrolls && (expanded ? !call.full.includes("ch elided…]") && !/\+\d+ more op/.test(call.full) : call.isWhole && call.rows.every((row) => Bun.stringWidth(row) <= inner)),
  };
}
const stands = (bound: fc.Arbitrary<Bound>, pane = fc.integer({ min: 56, max: 300 })): fc.Arbitrary<Stands> =>
  fc.record({ call, expanded: fc.boolean(), grants: fc.boolean(), session: fc.boolean(), bound, signs: preset, pane, at: fc.constant(0) }).map((now) => ({ ...now, at: choicesOf(now).indexOf("once") }));

test("omp's approval card has each line of what it is to do, or says that omp left something out (#2106)", () => {
  fc.assert(fc.property(stands(fc.constant(USUAL)), (now) => {
    const { screen, isWhole } = drawn(now), asked = omp.question!(screen) || null, { call, expanded } = now;
    expect(asked?.options.at(-1)?.label).toBe("Deny");
    if (!isWhole) expect(asked!.cut).toBe(true);
    // a command may have dots of its own, which nobody can tell from those
    else if (!call.full.includes("…")) {
      const said = (text: string): string => text.replace(/^Reason: .*\n/, "").replace(/^Command:\s/, ""), about = said(asked!.about!), whole = said(expanded ? call.full : call.rows.join("\n"));
      expect([asked!.cut, about, shows(about, whole)]).toEqual([undefined, about, true]);
    }
  }), { examples: [
    [{ call: { ...called("ast_edit", ["Pattern: oldApi($A)", "Replacement: newApi($A)", "+2 more ops", "Paths: src/**/*.ts"]), isWhole: false }, expanded: false, grants: false, session: false, bound: USUAL, signs: "unicode", pane: 120, at: 0 }],
    [{ call: called("bash", [`Command: ${elided(`echo ${"a-word ".repeat(303)}`.trimEnd())}`]), expanded: true, grants: false, session: true, bound: USUAL, signs: "unicode", pane: 290, at: 0 }],
  ] });
});

test("whatever keys omp was given, an answer on its approval card does what it says, or the terminal's screen stands there with none (#2106)", () => {
  const key = fc.constantFrom("up", "down", "enter", "escape", "ctrl+enter", "ctrl+q", "ctrl+y", "ctrl+p", "ctrl+n", "space", "tab", "y", "alt+enter");
  const usually = (one: string): fc.Arbitrary<string> => fc.oneof({ weight: 5, arbitrary: fc.constant(one) }, { weight: 1, arbitrary: key });
  const approve = fc.oneof({ weight: 2, arbitrary: fc.constant(USUAL.approve) }, { weight: 3, arbitrary: fc.uniqueArray(key, { minLength: 1, maxLength: 3 }) });
  const bound = fc.record({ up: usually("up"), down: usually("down"), select: usually("enter"), deny: usually("escape"), approve });
  // in a narrow pane its keys are cut
  const pane = fc.oneof(fc.integer({ min: 34, max: 62 }), fc.integer({ min: 34, max: 140 })), given = fc.tuple(stands(bound, pane), fc.nat({ max: 4 }), fc.nat({ max: 4 }));
  fc.assert(fc.property(given, ([first, from, to]) => {
    const all = choicesOf(first), choices = all.filter((choice) => choice !== "remember"), wanted = choices[to % choices.length]!, now = { ...first, at: from % all.length };
    const { screen } = drawn(now), asked = omp.question!(screen) || null, { up, down, select, deny, approve } = first.bound, isUsual = Object.entries(USUAL).every(([name, key]) => String(first.bound[name as keyof Bound]) === String(key));
    // a card is there wherever the row of the keys has room for those that approve
    if (isUsual && screen.includes(`${approve.map((key) => keyed(key, first.signs)).join("/")} a`)) expect(asked?.options).toHaveLength(choices.length);
    if (!asked?.options.length) return expect(asked).toEqual(UNREADABLE);
    let took: Choice | undefined;
    for (let presses = 0; presses < 9 && !took; presses++) {
      const press = omp.press!(drawn(now).screen, { options: [String(choices.indexOf(wanted) + 1)], text: null });
      if (!press || !("key" in press)) break;
      // in this order omp asks what a key is
      if (approve.includes(press.key)) took = "once";
      else if (press.key === deny) took = "deny";
      else if (press.key === up || press.key === down) now.at = (now.at + (press.key === up ? all.length - 1 : 1)) % all.length;
      else if (press.key === select) took = all[now.at];
      if (press.last) break;
    }
    // of a key that denies the row may have no room to tell: then what somebody allowed may be denied, and never the other way round
    expect(isUsual ? [wanted] : [wanted, undefined, ...screen.includes(" deny") ? [] : ["deny"]]).toContain(took);
  }), { examples: ([[["enter"], 119], [["ctrl+enter", "enter"], 36]] as const).map(([approve, pane]): [[Stands, number, number]] =>
    [[{ call: called("bash", ["Command: ls -la"]), expanded: false, grants: false, session: true, bound: { ...USUAL, approve }, signs: "unicode", pane, at: 0 }, 0, 2]]) });
});

test("a time that runs on in the title of omp's approval makes no other question of it (#2106)", () => {
  fc.assert(fc.property(stands(fc.constant(USUAL)), fc.integer({ min: 1, max: 900 }), (now, left) => {
    expect(omp.question!(drawn({ ...now, left }).screen)).toEqual(omp.question!(drawn(now).screen));
  }));
});

test("omp's question has none of the names of its tabs in it, however many rows they take (#1184)", () => {
  const name = fc.array(fc.string({ unit: fc.constantFrom("a", "e", "N", "7", "한"), minLength: 1, maxLength: 7 }), { minLength: 1, maxLength: 2 }).map((words) => within(words.join(" "), 16));
  const label = fc.oneof({ weight: 6, arbitrary: name }, { weight: 1, arbitrary: fc.constantFrom("Submit", "Review") });
  const words = fc.array(fc.string({ unit: fc.constantFrom("a", "e", "r", "7", "한"), minLength: 1, maxLength: 9 }), { minLength: 1, maxLength: 12 }).map((all) => `${all.join(" ")}?`);
  fc.assert(fc.property(fc.array(label, { minLength: 2, maxLength: 7 }), words, preset, fc.integer({ min: 32, max: 120 }), (labels, text, signs, pane) => {
    const inner = pane - 4, rows = [""], room = (chunk: string): boolean => !rows.at(-1) || Bun.stringWidth(rows.at(-1)! + chunk) <= inner;
    // packages/tui/src/components/tab-bar.ts: a row begins with a tab, or with what stands before one
    for (const chunk of [...labels, "Submit"].flatMap((one, at) => [...at > 0 ? ["  "] : [], ` ${one} `])) if (room(chunk)) rows[rows.length - 1] += chunk; else rows.push(chunk);
    const head = wrapped(text, inner), { pointer, radio, keys: { enter, up, down, escape, tab } } = PRESETS[signs];
    fc.pre(head.length <= 4);
    const answers = ["Local socket", "Other (type your own)"].map((one, at) => `${at === 0 ? pointer : " "} ${radio} ${one}`), hint = within(`${enter} select · n note · ${up}/${down} move · ${tab}/←/→ question · ${escape} cancel · Alt+H hide`, inner);
    const asked = omp.question!(boxed("Ask", [[...rows, ...head], answers, [hint]], pane, signs)) || null;
    expect(asked?.text.replace(/\s+/g, " ")).toBe(text);
    expect(asked?.options[0]?.label).toBe("Local socket");
  }), { examples: [[["Transport", "Targets", "Notes", "Narrow view"], "Which fictional answer should remain readable when this question wraps across a narrow terminal?", "unicode", 47]] });
});
