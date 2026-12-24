import { expect, it } from "bun:test";
import { herdrTerminal, inPieces } from "./herdr-terminal.ts";

it("cuts a long paste in no letter and at no line's end in two", () => {
  const cut = (end: string): string[] => inPieces(Buffer.from(`${"x".repeat(999_999)}${end}more`).toString("latin1")).map((piece) => Buffer.from(piece, "latin1").toString().replace(/^x+/, ""));
  expect(cut("가")).toEqual(["", "가more"]);
  expect(cut("\r\n")).toEqual(["", "\r\nmore"]);
  expect(cut("!")).toEqual(["!", "more"]);
  // bytes that are no letters at all are all there too
  const none = "\x80".repeat(1_000_001);
  expect(inPieces(none).join("") === none).toBe(true);
});

it("is over for who looks where herdr cannot hold it again, so that they come again", async () => {
  let holds = 0;
  const over = Promise.withResolvers<void>(), ended = Promise.withResolvers<string | undefined>();
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 80, rows: 24 }), place: async () => "another",
    hold: () => {
      if (holds++) throw new Error("no such program");
      return { over: over.promise, type() {}, size() {}, paint() {}, leave: over.resolve, kill() {} };
    },
  }, null, true);
  terminal.look({ screen() {}, print() {}, shown() {}, end: ended.resolve }, 0);
  expect(await ended.promise).toBeUndefined();
  expect(holds).toBe(2);
  await terminal.leave();
});
