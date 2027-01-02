import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { MOST, read, withWidth } from "./widths.ts";

const size = fc.option(fc.integer({ min: 1, max: 4_000 }), { nil: null }), tab = fc.constantFrom("|a", "|b", "|c", "/pc/x|a");

test("a tab has the width that it was given last, whatever the others are given, also once it was written down (#9036)", () => {
  fc.assert(fc.property(fc.array(fc.tuple(tab, size)), (given) => {
    const all = given.reduce((all, [tab, size]) => read(JSON.stringify([...withWidth(all, tab, size)])), read(null));
    expect(all).toEqual(new Map(given));
    // the one that was given last is the last to be forgotten
    expect([...all].at(-1)).toEqual(given.at(-1));
  }));
});

test("no more widths are kept than that many tabs, and those that were given last are", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 2 * MOST }), (count) => {
    const all = Array.from({ length: count }, (_, i) => i).reduce((all, i) => withWidth(all, `|${i}`, i + 1), read(null));
    expect([...all.values()]).toEqual(Array.from({ length: count }, (_, i) => i + 1).slice(-MOST));
  }), { numRuns: 30 });
});

test("what is no width is none, whatever is written down", () => {
  fc.assert(fc.property(fc.oneof(fc.json(), fc.string()), (raw) => { for (const [tab, size] of read(raw)) expect(typeof tab === "string" && (size === null || size > 0)).toBe(true); }));
});
