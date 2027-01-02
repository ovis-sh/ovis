import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { cells, joined, linesOf, numbered, paragraphs, placed, showsText } from "../screen.ts";

const HEADER = "• Queued follow-up inputs";
const OPEN = /^enter submit\s+(?:ctrl\+\]|\^\]) skip\s+\S+ main prompt(?:\s+\S+ next question)?$/;
const ROW = /^ *›? *\d+\. /;
/** What stands in the line for own words until somebody writes there. */
const EMPTY = ["Other", "Other (write an answer)", "Type your answer"];
interface Queue { asked: Asked; key?: string; cursor: number; write: number; answer: string[] }

/** Only the single shortcut Codex advertises, never Enter, a plain letter or a sequence. */
function shortcut(hint: string): string | null {
  const parts = /^(ctrl\+|⌃|\^)?(shift\+|⇧)?(alt\+|⌥\+?)?([a-z0-9↑↓←→])$/u.exec(hint);
  if (!parts) return null;
  const [, ctrl, shift, alt, key] = parts, arrow = { "↑": "up", "↓": "down", "←": "left", "→": "right" }[key!];
  return arrow ? ctrl || shift || alt ? [...ctrl ? ["ctrl"] : [], ...alt ? ["alt"] : [], ...shift ? ["shift"] : [], arrow].join("+") : null
    : alt && !ctrl && !shift ? `alt+${key}` : null;
}

/** A native queue, collapsed above the composer or open in its place. No rollout is guessed. */
function queue(screen: Screen, count: number): Queue | null {
  const lines = linesOf(screen), header = lines.lastIndexOf(HEADER);
  if (header < 0) return null;
  const raw = screen.split(/\r?\n/), tail = lines.slice(header + 1).filter(Boolean);
  if (count > 0) {
    const at = header + 1, rows = lines.slice(at).map((text, i) => ({ text, i: at + i })).filter(({ text }) => text && !/^─+$/.test(text));
    const [number, hint, composer] = rows;
    if (!number || !hint || !composer || !/^ {2}\? \d+ questions?(?: · \S+)?$/.test(number.text)
      || !/^ {4}\S+ to answer$/.test(hint.text) || !/^[›»] (?!\d+\.)/.test(composer.text)) return null;
    const key = shortcut(hint.text.trim().replace(/ to answer$/, ""));
    const label = hint.text.length - " to answer".length, marks = cells(raw[number.i]!), keys = cells(raw[hint.i]!);
    // A reply can quote all three rows. The count and hint are dim in Codex's own block, its shortcut is not.
    if (!key || !marks[2]?.dim || marks[2].italic || !keys.slice(4, label).every(cell => !cell.dim)
      || !keys.slice(label + 1).every(cell => cell.char === " " || cell.dim && !cell.italic)) return null;
    return { key, cursor: 0, write: -1, answer: [], asked: {
      text: "The question is out of view in the terminal.", away: true, about: null,
      options: [{ id: `open-${count}-${key}`, label: "Show the question", detail: null }], many: false, write: false,
    } };
  }
  if (!OPEN.test(joined(tail.slice(-1)))) return null;
  const footer = lines.findLastIndex(line => OPEN.test(line.trim())), body = lines.slice(header + 1, footer);
  while (body[0] === "") body.shift();
  while (body.at(-1) === "") body.pop();
  const [, at, all] = /^(\d+) of (\d+)$/.exec(body[0]?.trim() ?? "") ?? [];
  if (at) body.shift();
  const place = at ? placed(Number(at), Number(all)) : {};
  const first = body.findIndex(line => ROW.test(line));
  if (first >= 0) {
    const menu = body.slice(first), marked = menu.flatMap((line, i) => /^ *› \d+\. /.test(line) ? [i] : []);
    const rows = numbered(menu.map(line => line.replace("›", " "))), cursor = rows?.findIndex(row => row.at === marked[0]) ?? -1;
    const text = joined(body.slice(0, first));
    if (rows && rows.length > 1 && marked.length === 1 && cursor >= 0 && text) return { cursor, write: rows.length - 1, answer: [rows.at(-1)!.label, ...rows.at(-1)!.more], asked: {
      text, about: null, ...place, many: false, write: true,
      options: rows.slice(0, -1).map((row, i) => ({ id: String(i + 1), label: joined([row.label, ...row.more]), detail: null })),
    } };
    // an answer in words may begin with a number too; choices that are only half drawn are none
    if (marked.length > 1 || (rows?.length !== 1 && (marked.length > 0 || EMPTY.includes(rows?.at(-1)?.label ?? "")))) return null;
  }
  const parts = paragraphs(body), answer = parts.pop(), text = joined(parts.flat());
  if (!text || !answer?.length) return null;
  return { cursor: 0, write: 0, answer: answer.map(line => line.replace(/^ {2}(?:› )?/, "")), asked: { text, about: null, ...place, many: false, write: true, options: [] } };
}

export const queuedQuestion = (screen: Screen, count = 0): Asked | null => queue(screen, count)?.asked ?? null;

export function queuedPress(screen: Screen, { options, text }: Choice, count = 0): Press | null {
  const on = queue(screen, count);
  if (!on) return null;
  const { asked, key, cursor, write, answer } = on, state = JSON.stringify([cursor, answer]);
  if (key) return !text && options.length === 1 && options[0] === asked.options[0]!.id ? { at: key, key, last: true } : null;
  if (text && Array.from(text).some(char => { const code = char.codePointAt(0)!; return code < 32 && code !== 10 || code >= 127 && code <= 159; })) return null;
  // the line says the same while it is empty, so nothing could tell whether these words have arrived
  if (text && EMPTY.includes(text.replace(/\s+/g, " ").trim())) return null;
  // without choices the last paragraph is the answer: one with an empty line in it would read as part of the question
  if (text && asked.options.length === 0 && /\n\s*\n/.test(text.trim())) return null;
  const row = text ? write : asked.options.findIndex(option => option.id === options[0]);
  if (row < 0 || options.length !== (text ? 0 : 1)) return null;
  const isEmpty = EMPTY.includes(joined(answer)), isOurs = Boolean(text) && showsText(answer, text!);
  // somebody writes an answer there: neither a choice nor other words go past it
  if (!isEmpty && !isOurs) return null;
  if (row !== cursor) return { at: state, key: row > cursor ? "down" : "up" };
  if (text && !isOurs) return { at: state, text };
  return { at: state, key: "enter", last: true };
}
