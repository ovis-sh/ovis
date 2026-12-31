import { expect, it } from "bun:test";
import type { Tokens } from "marked";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { reader, tokensOf } from "./lexer.ts";

const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é", "😀"), minLength: 1, maxLength: 12 }), blanks = fc.string({ unit: fc.constantFrom(" ", "\t"), maxLength: 6 });
/** What each formula of a text says. */
const said = (text: string): string[] => { const all: string[] = []; void reader.walkTokens(tokensOf(text), (token) => { if (token.type === "maths") all.push((token as Tokens.Generic)["text"]); }); return all; };

it("keeps the blanks at both ends of each line of a formula, which is copied with them (#5257)", () => {
  const signs = fc.constantFrom(["$$", "$$"] as const, ["\\[", "\\]"] as const), line = fc.tuple(blanks, word, fc.oneof(blanks, fc.constantFrom("\\ ", "\\\\ ", " \\\\"))).map(([before, word, behind]) => `${before}\\text{${word}}${behind}`);
  fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 4 }), signs, (lines, [open, close]) => {
    expect(said(`So:\n\n${open}\n${lines.join("\n")}\n${close}\n\nand on.`)).toEqual([lines.join("\n")]);
  }), { examples: [[["  u = 1", "  v = 2"], ["$$", "$$"]]] });
});

it("leaves the blanks around a formula of one line out, but for the one that a \\ makes a sign of (#5257)", () => {
  const signs = fc.constantFrom(["$$", "$$"] as const, ["\\[", "\\]"] as const, ["See \\(", "\\) there."] as const);
  fc.assert(fc.property(signs, blanks, word, fc.constantFrom("", "\\ "), blanks, ([open, close], before, word, end, behind) => {
    expect(said(`${open}${before}\\text{${word}}${end}${behind}${close}`)).toEqual([`\\text{${word}}${end}`]);
  }), { examples: [[["See \\(", "\\) there."], "", "a", "\\ ", ""]] });
});
