import { expect, it } from "bun:test";
import { controlCommands , sendCommands } from "./windows-control.ts";

const scroll = (direction: string, column: number, row: number) => ({ type: "terminal.scroll", direction, lines: 3, source: "wheel", column, row });

it("hands herdr the browser's wheel reports as its own wheel events, at their 0-based cell", () => {
  expect(controlCommands("\x1b[<64;40;12M")).toEqual([scroll("up", 39, 11)]);
  expect(controlCommands("\x1b[<65;41;13M\x1b[<65;41;13M")).toEqual([scroll("down", 40, 12), scroll("down", 40, 12)]);
  expect(controlCommands("\x1b[<64;1;1M")).toEqual([scroll("up", 0, 0)]);
});

it("keeps a cell inside the u16 range herdr's command takes", () => {
  expect(controlCommands("\x1b[<64;99999;0M")).toEqual([scroll("up", 0xffff, 0)]);
});

it("types everything that is not only wheel reports: typing, a click, a wheel with a modifier, a release, a report with text around it", () => {
  for (const text of ["a", "\r", "\x1b[<0;5;5M", "\x1b[<80;5;5M", "\x1b[<64;5;5m", "\x1b[<64;5;5Ma", "x\x1b[<64;5;5M", "\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_"]) {
    expect(controlCommands(text)).toEqual([{ type: "terminal.input", text }]);
  }
});

// finding 7: herdr took the first wheel command and refused the next: part of the input reached the pane
it("hands over a write whose commands all went, loses one cut short after the first, and records none refused at once", () => {
  const told = (taken: number) => {
    const events: string[] = [];
    let sent = 0;
    const ok = sendCommands([{ n: 1 }, { n: 2 }, { n: 3 }], () => sent++ < taken, { now: () => { events.push("now"); }, lost: () => { events.push("lost"); }, begin: () => () => {} });
    return [ok, events];
  };
  expect(told(3)).toEqual([true, ["now"]]);
  expect(told(1)).toEqual([false, ["lost"]]);
  expect(told(0)).toEqual([false, []]);
});
