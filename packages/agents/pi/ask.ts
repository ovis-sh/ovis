import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { type Cell, cells, joined, linesOf, paragraphs, placed, SENDS, showsText, tabsIn, unwrapped } from "../screen.ts";

/** A question, and how it stands: the row the pointer is at, the ticks, what is typed on its line for own words. */
export interface Dialog {
  asked: Asked;
  cursor: number;
  ticks?: boolean[];
  own: string | null;
  /** How wide the pane is, where `own` may be the end of a longer text. */
  columns?: number;
  press?(answer: Choice): Press | null;
}

/** The questions of rpiv-ask-user-question, the extension many people have pi ask with: one at a time, then a look at all answers. */
const KEYS = /^ ?Enter to select · ↑\/↓ to navigate\b/;
const RULE = /^─{8,}$/;
const WRITE = "Type something.", /** Which ones have no answer yet stands behind it, where the pane has room for that. */ MISSES = /^⚠ Answer remaining q/;

/** Which of several questions is shown, by the row with the names of all. A narrow pane cuts that row, and nothing says so. */
function tabsOn(row: string): Pick<Asked, "topic" | "place" | "back"> {
  const bar = cells(row).filter(({ char }) => !/[←→]/.test(char)), isPlain = ({ char, color, dim }: Cell): boolean => char.trim() !== "" && !color && !dim;
  // a theme without backgrounds leaves the one that is shown plain, and dims or colours the others
  const tabs = tabsIn(bar.some((cell) => cell.char.trim() && !isPlain(cell)) ? bar.map((cell) => ({ ...cell, bold: isPlain(cell) })) : bar);
  if (!tabs) return {};
  const isWhole = row.includes("→"), topic = /^[□■] (.+)$/.exec(tabs.name)?.[1];
  // at the first one the key leads to the last
  return { ...topic && (isWhole || tabs.before + 1 < tabs.all) ? { topic } : {}, ...isWhole ? placed(tabs.before + 1, tabs.all - 1) : {}, ...tabs.before > 0 ? { back: "left" } : {} };
}

export function dialogOn(screen: Screen): Dialog | null {
  const lines = linesOf(screen);
  const keys = lines.findLastIndex((line) => KEYS.test(line));
  const end = lines.findLastIndex((line, at) => at < keys && RULE.test(line));
  const top = lines.findLastIndex((line, at) => at < end && RULE.test(line));
  if (top < 0 || lines.slice(keys + 1).filter(Boolean).length > 5) return null;
  const columns = Bun.stringWidth(lines[end]!);
  const several = lines[top + 1]!.startsWith(" ← "), { back, ...tab } = several ? tabsOn(screen.split(/\r?\n/)[top + 1]!) : {}, inner = lines.slice(top + 1 + Number(several), end), under = lines.slice(end + 1, keys).filter(Boolean);
  // a preview beside the answers, or a note that is being written
  if (inner.some((line) => /[│┌┐└┘]|^\s*(?:Notes:|Global note:|Note for this answer:)/.test(line))) return null;

  const first = under.length > 0 ? under.findIndex((line) => /^[❯ ] 1\. /.test(line)) : inner.findIndex((line) => /^[❯ ] 1\. /.test(line));
  const block = (under.length > 0 ? under : inner).slice(first).filter(Boolean);
  const rows: { pointer: boolean; box: string | undefined; label: string; more: string[] }[] = [];
  let submit: boolean | null = null;
  for (const line of block) {
    const [, pointer, number, box, label] = /^([❯ ]) (\d+)\.(?: \[([ ✔])\])? ?(.*)$/.exec(line) ?? [];
    if (label !== undefined && Number(number) === rows.length + 1) rows.push({ pointer: pointer === "❯", box, label, more: [] });
    else if (/^[❯ ] (?:Next|Submit)$/.test(line)) submit = line.startsWith("❯");
    else if (rows.length > 0 && submit === null && line.startsWith("  ")) rows.at(-1)!.more.push(line);
    else return null;
  }
  const cursor = submit ? rows.length : rows.findIndex(({ pointer }) => pointer);
  if (first < 0 || cursor < 0 || rows.filter(({ pointer }) => pointer).length + Number(submit === true) !== 1) return null;
  const options = () => rows.map(({ label, more }, at) => ({ id: String(at + 1), label: label.replace(/ ✔$/, ""), detail: more.length > 0 ? joined(more) : null }));

  if (under.length > 0) {
    const says = joined(under.slice(0, first)), misses = MISSES.test(says);
    if (!misses && says !== "Ready to submit your answers?") return null;
    // under its heading stand the answers, and it takes them also where some have none
    const given = inner.filter(Boolean).slice(1).map((line) => line.slice(2));
    return { asked: { ...SENDS, about: [...given, ...misses ? [says] : []].join("\n") || null, ...back ? { back } : {}, options: options().slice(0, 1) }, cursor, own: null };
  }
  const many = rows[0]!.box !== undefined, write = rows.pop();
  const own = write?.pointer ? write.label : null;
  if (!write || rows.length === 0 || many !== (submit !== null) || (!own && write.label !== WRITE && !write.pointer && !write.label.endsWith(" ✔"))) return null;
  // ticks and own words together: what somebody wrote in the terminal would go along
  if (many && (write.box !== " " || own)) return null;
  const words = paragraphs(inner.slice(0, first));
  const badge = words.length > 1 && /^ {2}\S/.test(words[0]![0]!) ? joined(words.shift()!) : null;
  const text = words.map((part) => unwrapped(part, columns - 2).join("\n")).join("\n\n");
  if (!text) return null;
  const ticks = many ? rows.map(({ box }) => box === "✔") : [], chosen = many ? ticks : rows.map(({ label }) => label.endsWith(" ✔"));
  const given = { options: chosen.flatMap((is, at) => is ? [String(at + 1)] : []), text: write.label.endsWith(" ✔") ? write.label.slice(0, -2) : null };
  return {
    asked: {
      text, about: badge, ...tab, many, write: !many, prose: true, ...several && (given.options.length > 0 || given.text !== null) ? { given } : {},
      /* on the line for own words that key moves the cursor */ ...own === null && back ? { back } : {}, options: options(),
    }, cursor, ticks, own,
    press: (answer) => press(answer, { rows: rows.length, many, ticks, cursor, own }),
  };
}

function press({ options, text, over }: Choice, { rows, many, ticks, cursor, own }: { rows: number; many: boolean; ticks: boolean[]; cursor: number; own: string | null }): Press | null {
  const at = JSON.stringify([cursor, ticks, own]);
  const chosen = options.map((id) => Number(id) - 1);
  if (chosen.some((row) => !(row >= 0 && row < rows)) || (many ? chosen.length === 0 || text : chosen.length !== (text ? 0 : 1))) return null;
  const to = (row: number, key: string, last?: true): Press => row === cursor ? { at, key, ...last ? { last } : {} } : { at, key: row > cursor ? "down" : "up" };
  if (many) {
    const other = ticks.findIndex((tick, row) => tick !== chosen.includes(row));
    return other >= 0 ? to(other, "space") : to(rows + 1, "enter", true);
  }
  if (!text) return to(chosen[0]!, "enter", true);
  // the line for own words is open as soon as the pointer is there
  if (own === null) return to(rows, "enter");
  if (own === "") return { at, text: text.replace(/\s*\n\s*/g, " ") };
  // what it was answered with before stands there, and goes as a whole
  return showsText([own], text) ? { at, key: "enter", last: true } : over?.text && showsText([own], over.text) ? { at, key: "ctrl+u" } : null;
}
