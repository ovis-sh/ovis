import { expect, it } from "bun:test";
import { inPieces } from "./herdr-terminal.ts";

it("cuts a long paste in no letter and at no line's end in two", () => {
  const cut = (end: string): string[] => inPieces(Buffer.from(`${"x".repeat(999_999)}${end}more`).toString("latin1")).map((piece) => Buffer.from(piece, "latin1").toString().replace(/^x+/, ""));
  expect(cut("가")).toEqual(["", "가more"]);
  expect(cut("\r\n")).toEqual(["", "\r\nmore"]);
  expect(cut("!")).toEqual(["!", "more"]);
  // bytes that are no letters at all are all there too
  const none = "\x80".repeat(1_000_001);
  expect(inPieces(none).join("") === none).toBe(true);
});
