import { describe, expect, it } from "bun:test";
import { KeyModeTracker } from "./key-modes.ts";

const after = (...frames: string[]) => {
  const tracker = new KeyModeTracker();
  for (const frame of frames) tracker.feed(frame);
  return tracker.modes;
};
const kitty = (...frames: string[]) => after(...frames).kittyFlags;

describe("KeyModeTracker", () => {
  it("follows kitty's flag stack: push, pop, and set by all bits, by setting and by resetting", () => {
    expect(kitty("\x1b[>1u")).toBe(1);
    expect(kitty("\x1b[>1u", "\x1b[>7u")).toBe(7);
    expect(kitty("\x1b[>1u\x1b[>7u\x1b[<u")).toBe(1);
    expect(kitty("\x1b[>1u\x1b[>7u\x1b[<5u")).toBe(0);
    expect(kitty("\x1b[>u")).toBe(0);
    expect(kitty("\x1b[=5u")).toBe(5);
    expect(kitty("\x1b[>1u\x1b[=5;1u\x1b[=2;2u")).toBe(7);
    expect(kitty("\x1b[>7u\x1b[=1;3u")).toBe(6);
    // a query changes nothing; a push past eight entries drops the oldest
    expect(kitty("\x1b[>3u\x1b[?u")).toBe(3);
    expect(kitty(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((flags) => `\x1b[>${flags}u`), "\x1b[<7u")).toBe(2);
    expect(kitty(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((flags) => `\x1b[>${flags}u`), "\x1b[<8u")).toBe(0);
  });

  it("keeps the main and alternate screens' kitty stacks apart", () => {
    expect(kitty("\x1b[>1u\x1b[?1049h")).toBe(0);
    expect(kitty("\x1b[>1u\x1b[?1049h\x1b[>3u")).toBe(3);
    expect(kitty("\x1b[>1u\x1b[?1049h\x1b[>3u\x1b[?1049l")).toBe(1);
    expect(kitty("\x1b[?1049h\x1b[>3u\x1b[?1049l\x1b[?47h")).toBe(3);
    expect(kitty("\x1b[?1047h\x1b[>3u\x1b[?1047l")).toBe(0);
  });

  it("reads a sequence that hc's frames split anywhere", () => {
    expect(kitty("\x1b", "[", ">", "1", "5", "u")).toBe(15);
    expect(after("x\x1b[?", "1h").applicationCursor).toBe(true);
    expect(after("\x1b[>4;", "2m").modifyOtherKeys).toBe(2);
  });

  it("follows modifyOtherKeys: a level, and off by every resource reset", () => {
    expect(after("\x1b[>4;2m").modifyOtherKeys).toBe(2);
    expect(after("\x1b[>4;1m").modifyOtherKeys).toBe(1);
    for (const off of ["\x1b[>4m", "\x1b[>4;0m", "\x1b[>4n", "\x1b[>m", "\x1b[>n"]) expect(after("\x1b[>4;2m", off).modifyOtherKeys).toBe(0);
    // another resource leaves it
    expect(after("\x1b[>4;2m\x1b[>1;2m").modifyOtherKeys).toBe(2);
  });

  it("puts every mode back on RIS, and only the cursor mode on DECSTR", () => {
    expect(after("\x1b[?1h\x1b[>4;2m\x1b[>1u\x1b[?1049h\x1b[>3u\x1bc")).toEqual({ applicationCursor: false, kittyFlags: 0, modifyOtherKeys: 0 });
    expect(after("\x1b[?1049h\x1b[>3u\x1bc\x1b[?1049h")).toEqual({ applicationCursor: false, kittyFlags: 0, modifyOtherKeys: 0 });
    expect(after("\x1b[?1h\x1b[>4;2m\x1b[>1u\x1b[!p")).toEqual({ applicationCursor: false, kittyFlags: 1, modifyOtherKeys: 2 });
  });
});
