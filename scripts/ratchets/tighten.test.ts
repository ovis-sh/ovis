import { describe, expect, it } from "bun:test";
import { CYCLES, LONG_FILES, VIOLATIONS } from "./measure.ts";
import { lowered, measuredEntries, regained, tightenCounts, tightenCycles, tightenLongFiles } from "./tighten.ts";

describe("tightening long files", () => {
  const record = { limit: 1500, roles: ["host"], files: { "a.ts": 2000, "b.ts": 1800, "c.ts": 1700, "gone.ts": 1600 } };

  it("lowers an entry to its file's length and takes out one the limit holds or whose file is gone", () => {
    expect(tightenLongFiles(record, new Map([["a.ts", 1900], ["b.ts", 1800], ["c.ts", 1500]]))).toEqual({ limit: 1500, roles: ["host"], files: { "a.ts": 1900, "b.ts": 1800 } });
  });

  it("never raises an entry, and never lists a file the record does not", () => {
    expect(tightenLongFiles(record, new Map([["a.ts", 2100], ["b.ts", 1800], ["c.ts", 1700], ["gone.ts", 1600], ["new.ts", 3000]])).files)
      .toEqual({ "a.ts": 2000, "b.ts": 1800, "c.ts": 1700, "gone.ts": 1600 });
  });
});

describe("tightening counts", () => {
  it("lowers each count to what its file makes and takes out a file that makes none", () => {
    expect(tightenCounts({ "a.ts": 3, "b.ts": 2, "c.ts": 1 }, { "a.ts": 1, "b.ts": 2 })).toEqual({ "a.ts": 1, "b.ts": 2 });
  });

  it("never raises a count, and never adds a file, whatever the files make", () => {
    const record = { "a.ts": 2, "b.ts": 1 };
    for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) for (let c = 0; c <= 2; c++) {
      const tight = tightenCounts(record, { "a.ts": a, "b.ts": b, "c.ts": c });
      expect(Object.keys(tight).every((file) => file in record && tight[file]! <= record[file as keyof typeof record] && tight[file]! > 0)).toBe(true);
    }
  });
});

describe("tightening cycles", () => {
  const record = [["a.ts", "b.ts", "c.ts"], ["d.ts", "e.ts"]];

  it("writes a cut cycle as what is left of it and drops one that is gone", () => {
    expect(tightenCycles(record, [["a.ts", "c.ts"]])).toEqual([["a.ts", "c.ts"]]);
    expect(tightenCycles(record, [["d.ts", "e.ts"], ["a.ts", "b.ts"]])).toEqual([["a.ts", "b.ts"], ["d.ts", "e.ts"]]);
  });

  it("never adds a cycle or a file the record does not hold, whatever cycles the code has", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"];
    const groups = Array.from({ length: 2 ** files.length }, (_, mask) => files.filter((_, at) => mask & (1 << at))).filter((group) => group.length > 1);
    for (const group of groups) {
      for (const cycle of tightenCycles(record, [group])) expect(record.some((known) => cycle.every((file) => known.includes(file)))).toBe(true);
    }
    expect(tightenCycles(record, [["a.ts", "b.ts", "c.ts", "f.ts"], ["e.ts", "f.ts"]])).toEqual([]);
  });
});

describe("the tighten report", () => {
  const records = { longFiles: { limit: 1500, roles: ["host"], files: { "a.ts": 2000 } }, violations: { "v.ts": 2 }, agentFolders: {}, cycles: [["c.ts", "d.ts", "e.ts"]] };

  it("measures each recorded entry, a recorded cycle by the files of the cycles it holds", () => {
    expect(measuredEntries(records, { lengths: new Map([["a.ts", 1900], ["new.ts", 9000]]), violations: { "v.ts": 1, "w.ts": 4 }, agentFolders: {}, cycles: [["c.ts", "d.ts"], ["x.ts", "y.ts"]] }))
      .toEqual({ [`${LONG_FILES} a.ts`]: 1900, [`${VIOLATIONS} v.ts`]: 1, [`${CYCLES} c.ts d.ts e.ts`]: 2 });
  });

  it("names an entry that measures more than at the previous run, and no entry that is new or went down", () => {
    expect(regained({ "a": 1900, "b": 3, "c": 2 }, { "a": 1950, "b": 1, "c": 2, "d": 7 })).toEqual(["a: 1900 -> 1950"]);
  });

  it("lists each lowered or removed entry with its old and new value", () => {
    expect(lowered(VIOLATIONS, { "v.ts": 2, "w.ts": 1, "x.ts": 3 }, { "v.ts": 1, "x.ts": 3 })).toEqual([`${VIOLATIONS} v.ts: 2 -> 1`, `${VIOLATIONS} w.ts: 1 -> removed`]);
  });
});
