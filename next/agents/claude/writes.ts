import type { Screen, Written } from "../agent.ts";
import { type Cell, cells } from "../screen.ts";

/**
 * The answer Claude Code draws while it writes it. Nothing but its screen has that: the record gets a part of an answer
 * once it is complete. The screen shows whole lines of it, as it understood the Markdown and without most of its signs.
 */

const isDot = (text: string | undefined): boolean => text === "●" || /* on a Mac */ text === "⏺";
/** The colour of the dot before its own words: of its dark and light themes, and of the two with a terminal's 16 colours. The dot of a tool or of thinking has another. */
const WORDS = new Set(["38;2;255;255;255", "38;2;0;0;0", "38;5;15", "38;5;0"]);
/** Of what is no word of its own: a tool's line, thinking, a hint. */
const GREY = /^38;(?:2;(\d+);\1;\1|5;[78])$/;
const RULE = /^─{8,}$/;
/** It works: so says the line under its input, or, while something stands in that, the one over it. */
const HINT = /\besc to interrupt\b/, WORKS = /^[·✢✳✶✻✽*] \S.*…(?: \(.*\))?$/;
/** What Claude draws over its last line for somebody who has scrolled up: an earlier part of the conversation is there. */
const SCROLLED = /(?:^|\s{2,})(?:Jump to bottom · \S+ to scroll|\d+ new messages? \(\S+\) ↓)$/;

interface Row { text: string; cells: Cell[] }
/** The lines of the answer that are there, the first with its dot where that is `whole`. */
interface Glimpse { rows: Row[]; whole: boolean; columns: number }

/** Reads one screen after the other, as an answer that is longer than the screen leaves it at the top. */
export function writes(): (screen: Screen) => Written | null {
  let part = 0, rows: Row[] = [], top = 0;
  return (screen) => {
    const now = glimpse(screen);
    if (!now) return null;
    if (now.whole) {
      const [was, is] = [rows[0]?.text, now.rows[0]!.text];
      if (was === undefined || !(is.startsWith(was) || was.startsWith(is))) part += 1;
      [rows, top] = [now.rows, 0];
    } else {
      const from = joint(rows, now.rows, top);
      // what came between two looks is nowhere: no more is told of this part
      if (from !== null) [rows, top] = [[...rows.slice(0, from), ...now.rows], from];
    }
    return rows.length > 0 ? { part, text: markdown(rows, now.columns) } : null;
  };
}

function glimpse(screen: Screen): Glimpse | null {
  const all: Row[] = screen.split("\n").map((line) => { const row = cells(line.replace("\r", "")); return { cells: row, text: textOf(row) }; });
  const under = all.findLastIndex(({ text }) => RULE.test(text)), over = all.findLastIndex(({ text }, at) => at < under && (RULE.test(text) || /^─{2,} .+─$/.test(text)));
  if (over < 0 || !all[over + 1]!.text.startsWith("❯") || !(all.slice(under + 1).some(({ text }) => HINT.test(text)) || all.slice(0, over).some(({ text }) => WORKS.test(text)))) return null;
  if (SCROLLED.test(all.slice(0, over).findLast(({ text }) => text)?.text ?? "")) return null;

  const dot = all.findLastIndex(({ cells: [mark] }, at) => at < over && isDot(mark?.char) && WORDS.has(mark!.color)), start = Math.max(dot, 0);
  // a tool's line may stand in the same columns: its margin is coloured, for a dot that blinks, or all of it is grey
  const own = ({ cells: row, text }: Row, at: number): boolean => at === dot || !text
    || (row.slice(0, 2).every(({ char, color, back }) => char === " " && !color && !back) && !/^\s*⎿/.test(text) && row.some(({ char, color }) => char.trim() && !GREY.test(color)));
  const end = all.findIndex((row, at) => at >= start && (at === over || !own(row, at)));
  // a message after it, and not one that only waits for its end
  if (all.slice(end, over).some(({ cells: [mark] }) => mark?.char === "❯" && mark.back) && !all.slice(end, over).some(({ text }) => /^ {2}⎿ +Queued\b/.test(text))) return null;
  const rows = all.slice(start, all.slice(0, end).findLastIndex(({ text }) => text) + 1);
  // the dot is there before the first word is
  return rows.length > 0 && !isDot(rows[0]!.text) ? { rows, whole: dot >= 0, columns: all[under]!.text.length } : null;
}

/** Where in `rows` those that are seen `now` begin, not before `top`, where the last ones did: all agree but the last line, which grows, or the table that is still drawn. */
function joint(rows: readonly Row[], now: readonly Row[], top: number): number | null {
  const table = rows.at(-1)?.text.trimStart().startsWith("└") ? rows.findLastIndex(({ text }) => text.trimStart().startsWith("┌")) : rows.length;
  for (let from = top; from < rows.length; from++) {
    let at = from;
    while (at < rows.length && rows[at]!.text === now[at - from]?.text) at++;
    if (rows.slice(from, at).filter(({ text }) => text).length < 2) continue;
    if (at === rows.length || at >= table || (at === rows.length - 1 && now[at - from]?.text.startsWith(rows[at]!.text))) return from;
  }
  return null;
}

/** So many columns stand before all of an answer. */
const MARGIN = 2;
const ITEM = /^ *(?:[-•]|\d+\.|[a-z]{1,4}\.) /;
/** The two colours of the terminal's 16 that one theme has for `code` and all have for some words of a program. */
const MARK = new Set(["38;5;12", "38;5;4"]);
const isTable = (text: string): boolean => /^ *┌[─┬]+┐$/.test(text), isQuote = (text: string): boolean => /^ *▎/.test(text);

/** The Markdown that Claude drew these lines from, as far as they tell it. */
function markdown(drawn: readonly Row[], columns: number): string {
  // the sign of an item comes before its words, and alone it would make a heading of the line above
  return blocks(drawn.slice(0, drawn.findLastIndex(({ text }) => !/^\s*(?:[^\p{L}\p{N}└]*|\d+\.|[a-z]{1,4}\.)$/u.test(text)) + 1).map(({ cells: row }) => row.slice(MARGIN)), columns - MARGIN).join("\n");
}

function blocks(rows: readonly Cell[][], columns: number): string[] {
  const out: string[] = [], texts = rows.map(textOf);
  /** To the first line from `at` on that is not so any more. */
  const until = (at: number, so: (text: string, at: number) => boolean): number => { const end = texts.findIndex((text, i) => i >= at && !so(text, i)); return end < 0 ? rows.length : end; };
  for (let at = 0, end; at < rows.length; at = end) {
    const text = texts[at]!;
    if (!text) { out.push(""); end = at + 1; continue; }
    if (isTable(text)) {
      end = until(at, (row) => !/^ *└/.test(row)) + 1;
      out.push(...table(rows.slice(at + 1, end - 1)));
      continue;
    }
    if (isQuote(text)) {
      end = until(at, isQuote);
      const from = text.indexOf("▎") + 2;
      out.push(...blocks(rows.slice(at, end).map((row) => row.slice(from).map((cell) => ({ ...cell, italic: false }))), columns - from).map((line) => `> ${line}`));
      continue;
    }
    end = until(at, (row) => row !== "" && !isTable(row) && !isQuote(row));
    if (isProgram(rows.slice(at, end))) {
      // an empty line in it does not end it
      for (let next = end + 1; next < rows.length && texts[next]; next = end + 1) {
        const more = until(next, Boolean);
        if (!isProgram(rows.slice(next, more))) break;
        end = more;
      }
      out.push(...fence(rows.slice(at, end), columns));
    } else if (isMarked(rows[at]!)) {
      end = until(at, (row, i) => i < end! && isMarked(rows[i]!));
      while (end + 1 < rows.length && !texts[end] && isMarked(rows[end + 1]!)) end = until(end + 1, (row, i) => row !== "" && isMarked(rows[i]!));
      out.push(...fence(rows.slice(at, end), columns));
    } else {
      end = until(at, (row, i) => i < end! && (i === at || !isMarked(rows[i]!)));
      out.push(...lines(rows.slice(at, end), columns));
    }
  }
  return out;
}

/** A program in a language it knows has colours of the 16. */
const isProgram = (rows: readonly Cell[][]): boolean => rows.some((row) => row.some(({ color }) => color.startsWith("38;5;") && !MARK.has(color)));
/** All of a line is `code`: it is what stood in a fence without a language. */
const isMarked = (row: readonly Cell[]): boolean => row.some(({ char }) => char.trim()) && row.every(({ char, color }) => !char.trim() || (color !== "" && (color.startsWith("38;2;") || MARK.has(color))));

function fence(rows: readonly Cell[][], columns: number): string[] {
  const text = joinedAt(rows, columns, (_, next) => next[0]?.char !== " ").map(textOf), sign = text.some((line) => line.includes("```")) ? "~~~~" : "```";
  return [sign, ...text, sign];
}

function lines(rows: readonly Cell[][], columns: number): string[] {
  const whole = joinedAt(rows, columns, (line, next) => indent(next) === (ITEM.exec(textOf(line))?.[0].length ?? indent(line)));
  const [first] = whole, alone = whole.length === 1 && first!.every(({ char, bold }) => !char.trim() || bold);
  if (alone && !/[.:!?。]$/.test(textOf(first!))) return [`${first!.some(({ italic }) => italic) ? "#" : "##"} ${inline(first!.map((cell) => ({ ...cell, bold: false, italic: false }))).trim()}`];
  return whole.map((line) => {
    const sign = ITEM.exec(textOf(line))?.[0];
    // an inner list counts with letters
    if (sign) return sign.replace(/[a-z]+\./, "1.") + inline(line.slice(sign.length));
    return " ".repeat(indent(line)) + inline(line.slice(indent(line))).replace(/^(?=[#>+])/, "\\");
  });
}

/** Lines as they were before they were wrapped: one goes on where the first word of the next had no room, if `may` it. */
function joinedAt(rows: readonly Cell[][], columns: number, may: (line: Cell[], next: Cell[]) => boolean): Cell[][] {
  const whole: Cell[][] = [];
  let last = "";
  for (const row of rows) {
    const text = textOf(row), word = text.trimStart().split(" ")[0]!, width = Bun.stringWidth(last), line = whole.at(-1);
    if (line && width + 1 + Bun.stringWidth(word) > columns && may(line, row)) {
      // a word that is longer than a line is broken where that is full: no space stood there
      const broken = width >= columns - 1 && Bun.stringWidth(last.split(" ").at(-1)! + word) > columns - indent(row);
      whole[whole.length - 1] = [...line.slice(0, line.findLastIndex(({ char }) => char.trim()) + 1), ...broken ? [] : [{ ...row[0]!, char: " " }], ...row.slice(indent(row))];
    } else whole.push(row);
    last = text;
  }
  return whole;
}

function table(rows: readonly Cell[][]): string[] {
  const lines: string[][][] = [[]];
  for (const row of rows) if (/^ *├/.test(textOf(row))) lines.push([]); else lines.at(-1)!.push(columnsOf(row));
  const [head, ...body] = lines.map((parts) => `| ${parts[0]?.map((_, at) => parts.map((part) => part[at]).filter(Boolean).join(" ")).join(" | ")} |`);
  return [head!, head!.replace(/(?:\\.|[^|])+/g, " --- "), ...body];
}
function columnsOf(row: readonly Cell[]): string[] {
  const edges = row.flatMap(({ char }, at) => char === "│" ? [at] : []);
  return edges.slice(1).map((edge, at) => inline(row.slice(edges[at]! + 1, edge)).trim().replaceAll("|", "\\|"));
}

/** The words of a line, with the signs for what is bold, slanted or `code`. */
function inline(line: readonly Cell[]): string {
  const runs: { sign: string; code: boolean; words: string }[] = [];
  for (const { char, bold, italic, color } of line) {
    const run = { sign: `${bold ? "**" : ""}${italic ? "*" : ""}`, code: color !== "", words: char }, last = runs.at(-1);
    if (last && last.sign === run.sign && last.code === run.code) last.words += char; else runs.push(run);
  }
  return runs.map(({ sign, code, words }) => {
    const [, before, own, after] = /^(\s*)(.*?)(\s*)$/su.exec(words)!;
    return own ? `${before}${sign}${code ? `\`${own}\`` : escaped(own!)}${sign}${after}` : words;
  }).join("").trimEnd();
}
/** Signs that Claude shows as they are, which would mean something here; an address has none. */
const escaped = (words: string): string => words.replace(/https?:\/\/\S+|[*_`]|\\(?=[!-/:-@[-`{-~])/g, (sign) => sign.length > 1 ? sign : `\\${sign}`);

const indent = (row: readonly Cell[]): number => Math.max(0, row.findIndex(({ char }) => char !== " "));
const textOf = (row: readonly Cell[]): string => row.map(({ char }) => char).join("").trimEnd();
