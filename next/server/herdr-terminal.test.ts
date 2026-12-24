import { expect, it } from "bun:test";
import { PIECES } from "./herdr-terminal.ts";

it("cuts a long paste in no letter and at no line's end in two", () => {
  const cut = (end: string): string[] => Buffer.from(`${"x".repeat(999_999)}${end}more`).toString("latin1").match(PIECES)!.map((piece) => Buffer.from(piece, "latin1").toString().replace(/^x+/, ""));
  expect(cut("가")).toEqual(["", "가more"]);
  expect(cut("\r\n")).toEqual(["", "\r\nmore"]);
  expect(cut("!")).toEqual(["!", "more"]);
});
