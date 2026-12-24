import { expect, it } from "bun:test";
import { tidied } from "./long.ts";

/** A screen of 24 cells across: the second one of a wide letter has nothing. */
const screen = (...rows: string[]): string[][] => rows.map((row) => { const cells = Array.from(row).flatMap((letter) => /\p{Script=Hangul}/u.test(letter) ? [letter, ""] : [letter]); return [...cells, ...Array<string>(24 - cells.length).fill(" ")]; });

it("takes the text of a long mark only where it was marked, and cuts off what was printed before the PC told the first time", () => {
  const cells = screen("$ bun test pay", "14 pass (it is done).", "테스트가 끝났다.", "$ ls"), up = (text: string, row = 1, col = 20): string | null => tidied({ from: { row, col }, cells }, true, text);
  const right = "an old line\n$ bun test pay\n14 pass (it is done).";
  expect(up(right)).toBe(right);
  // five more lines had come: the same place is further up, with the signs behind its last letter
  expect(up(`${right}\n테스트가 끝났다.\n$ ls\nsrc\ntests\n$`)).toBe(right);
  expect(up(`${right}\n테스트가 끝났다.\n$ ls`, 2, 15)).toBe(`${right}\n테스트가 끝났다.`);
  // it is not there any more, or twice
  expect(up("other lines\nfrom elsewhere")).toBeNull();
  expect(up(`${right}\n$ bun test pay\n14 pass (it is done).\n$ ls`)).toBeNull();
  // a mark that is shorter than what is compared
  expect(up("done).")).toBe("done).");
  // downwards it has to begin there
  const down = (text: string): string | null => tidied({ from: { row: 2, col: 0 }, cells }, false, text);
  expect([down("테스트가 끝났다.\n$ ls\nsrc"), down("$ ls\nsrc\ntests")]).toEqual(["테스트가 끝났다.\n$ ls\nsrc", null]);
  // nothing stood there that could be compared
  expect(tidied({ from: { row: 0, col: 3 }, cells: screen("", "") }, true, "a\nb")).toBe("a\nb");
});
