import { expect, it } from "bun:test";
import type { Token } from "marked";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { tokensOf } from "./lexer.ts";

/** The links of a text: the words of each, and the file it leads to, where the target of a link may have a sign written as `%20` and names a place in the file behind a `#`. */
function linksIn(text: string): { words: string; file: string }[] {
  const links: { words: string; file: string }[] = [], wordsOf = (tokens: readonly Token[]): string => tokens.map((token) => "tokens" in token && token.tokens ? wordsOf(token.tokens) : "text" in token ? String(token.text) : token.raw).join("");
  reads(text, (token) => { if (token.type === "link") links.push({ words: wordsOf((token as { tokens?: Token[] }).tokens ?? []), file: decodeURIComponent(String((token as { href?: string }).href).split("#")[0]!) }); });
  return links;
}
const reads = (text: string, each: (token: Token) => void): void => { const walk = (tokens: readonly Token[]): void => { for (const token of tokens) { each(token); const { tokens: inner, items, header, rows } = token as { tokens?: Token[]; items?: Token[]; header?: { tokens: Token[] }[]; rows?: { tokens: Token[] }[][] }; walk(inner ?? []); walk(items ?? []); for (const cell of [...header ?? [], ...(rows ?? []).flat()]) walk(cell.tokens); } }; walk(tokensOf(text)); };

/** Names as people and programs give them: with blanks, signs that Markdown or an address reads, and such as a line of JSON writes otherwise. */
const name = fc.array(fc.constantFrom("report", "My", " ", "보고서", ".pdf", "'", "\"", "}", "{", "%20", "%", "#2", "&", "(1)", "[x]", "_", "__", "*", "~", "$", "`", "<b>", ":", "😀", "é"), { minLength: 1, maxLength: 6 }).map((parts) => `${parts.join("")}x`);
const path = fc.tuple(fc.constantFrom("/", "/tmp/", "/Users/u/My Documents/", "C:\\Users\\u\\", "D:/work/"), fc.array(name, { maxLength: 2 }), name).map(([root, folders, last]) => ({ path: `${root}${folders.map((one) => one + (root.includes("\\") ? "\\" : "/")).join("")}${last}`, name: last }));
/** JSON has more than one way to write a sign. */
const written = (text: string, plain: boolean): string => plain ? JSON.stringify(text) : `"${Array.from(text, (sign) => sign === "/" ? "\\/" : /^[a-z ]$/.test(sign) ? sign : sign.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")).join("")}"`;
const more = fc.array(fc.constantFrom('page_number="4"', 'line_range_start="12"', 'note=""'), { maxLength: 2 }).map((all) => [...new Set(all)]);
const cite = (parts: readonly string[], blank = " ", end = ""): string => `:codex-file-citation{${parts.join(blank)}${end}}`;
/** Where in an answer it may stand. In a table a `|` parts what stands there. */
const PLACES = ["X", "The report is ready: X", "See X.", "보고서는 X에 있습니다", "- one\n- X, and more", "> X", "# X", "| a | b |\n| - | - |\n| X | c |", "First X\nand then", "1. **Done**: X"] as const, place = fc.constantFrom(...PLACES);

it("a file of this PC that Codex cites is a link to it by its name, wherever that stands and however it is written (#2612)", () => {
  fc.assert(fc.property(path, fc.constantFrom("source", "output"), more, fc.boolean(), fc.boolean(), fc.constantFrom(" ", "  ", "\t"), fc.constantFrom("", " "), place, ({ path, name }, purpose, others, last, plain, blank, end, at) => {
    const parts = [`path=${written(path, plain)}`, ...others, `purpose="${purpose}"`], text = at.replace("X", () => cite(last ? parts.toReversed() : parts, blank, end));
    expect(linksIn(text)).toEqual([{ words: name, file: path }]);
  }), { examples: [
    [{ path: "/tmp/My report.pdf", name: "My report.pdf" }, "output", [], false, true, " ", "", "The report is ready: X"], [{ path: "C:\\Users\\u\\My Docs\\report.docx", name: "report.docx" }, "source", ['page_number="4"'], true, true, " ", "", "See X."],
    [{ path: "/tmp/a}b%20#2.pdf", name: "a}b%20#2.pdf" }, "output", [], false, true, " ", "", "X"],
  ] });
});

it("what names no file of this PC so, is not whole or stands in code stays as it was written (#2612)", () => {
  const file = 'path="/tmp/report.pdf"', out = 'purpose="output"', all = cite([file, out]);
  const none = [
    all.slice(0, -1), `:codex-file-citation{${file}`, ":codex-file-citation{}", cite([file]), cite([out]), cite([file, file, out]), cite([file, out, 'mode="live"']), cite([file, 'purpose="other"']), cite([file, out, "broken"]),
    ...['"report.pdf"', '"~/report.pdf"', '"/tmp/out/"', '""', '"/tmp/\\q.pdf"'].map((path) => cite([`path=${path}`, out])),
    // to look at a path of a network, however it is written, a PC with Windows would call that network
    ...["//server/share/a.txt", "\\\\server\\share\\a.txt", "/\\server/a.txt", "/tmp/a\u007fb", "/tmp/a\nb"].flatMap((path) => [true, false].map((plain) => cite([`path=${written(path, plain)}`, out]))),
    ...["`X`", "``X``"].map((code) => code.replace("X", () => all)),
  ];
  for (const at of PLACES) for (const one of none) expect([at, one, linksIn(at.replace("X", () => one))]).toEqual([at, one, []]);
  for (const code of ["```text\nX\n```", "~~~\nX\n~~~", "> ```\n> X\n> ```", "- a\n\n  ```\n  X\n  ```", "    X"]) expect([code, linksIn(code.replace("X", () => all))]).toEqual([code, []]);
  // but an address in one is what it is anywhere
  expect(linksIn(cite(['path="https://example.com/x.pdf"', out])).map(({ file }) => file)).toEqual([expect.stringMatching(/^https:\/\/example\.com\/x\.pdf/)]);
});
