import { describe, expect, it } from "bun:test";
import { CYCLES, LONG_FILES, VIOLATIONS } from "./measure.ts";
import { type Records, lowered, measuredEntries, parseOptions, recordText, regained, tighten, tightenCounts, tightenCycles, tightenLongFiles } from "./tighten.ts";

describe("tightening long files", () => {
  const record = { limit: 1500, roles: ["host"], files: { "a.ts": 2000, "b.ts": 1800, "c.ts": 1700, "gone.ts": 1600, "strict.ts": 1200 } };

  it("lowers an entry to its file's length and takes out one the limit now holds lower or whose file is gone", () => {
    expect(tightenLongFiles(record, new Map([["a.ts", 1900], ["b.ts", 1800], ["c.ts", 1500], ["strict.ts", 1300]])).files)
      .toEqual({ "a.ts": 1900, "b.ts": 1800, "strict.ts": 1200 });
  });

  it("keeps an entry at or under the limit, which the limit would loosen, and lowers it to its file", () => {
    expect(tightenLongFiles(record, new Map([["strict.ts", 1100]])).files["strict.ts"]).toBe(1100);
  });

  it("never raises an entry, and never lists a file the record does not", () => {
    expect(tightenLongFiles(record, new Map([["a.ts", 2100], ["b.ts", 1800], ["c.ts", 1700], ["gone.ts", 1600], ["strict.ts", 1400], ["new.ts", 3000]])).files)
      .toEqual({ "a.ts": 2000, "b.ts": 1800, "c.ts": 1700, "gone.ts": 1600, "strict.ts": 1200 });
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
  const records: Records = { longFiles: { limit: 1500, roles: ["host"], files: { "a.ts": 2000 } }, violations: { "v.ts": 2 }, agentFolders: {}, cycles: [["c.ts", "d.ts", "e.ts", "f.ts"]] };
  const holder = `${CYCLES} c.ts d.ts e.ts f.ts`;

  it("measures each recorded entry, and a recorded cycle by the cycles it holds", () => {
    expect(measuredEntries(records, { lengths: new Map([["a.ts", 1900], ["new.ts", 9000]]), violations: { "v.ts": 1, "w.ts": 4 }, agentFolders: {}, cycles: [["d.ts", "c.ts"], ["x.ts", "y.ts"]] }))
      .toEqual({ counts: { [`${LONG_FILES} a.ts`]: 1900, [`${VIOLATIONS} v.ts`]: 1 }, cycles: { [holder]: [["c.ts", "d.ts"]] } });
  });

  it("names an entry that measures more than at the previous run, and no entry that is new or went down", () => {
    expect(regained({ counts: { "a": 1900, "b": 3, "c": 2 }, cycles: {} }, { counts: { "a": 1950, "b": 1, "c": 2, "d": 7 }, cycles: {} })).toEqual(["a: 1900 -> 1950"]);
  });

  it("names a recorded cycle whose cycles rejoined, though they hold as many files as before", () => {
    const before = { counts: {}, cycles: { [holder]: [["c.ts", "d.ts"], ["e.ts", "f.ts"]] } };
    expect(regained(before, { counts: {}, cycles: { [holder]: [["c.ts", "d.ts", "e.ts", "f.ts"]] } })).toEqual([`${holder}: [c.ts, d.ts] [e.ts, f.ts] -> [c.ts, d.ts, e.ts, f.ts]`]);
    expect(regained(before, { counts: {}, cycles: { [holder]: [["c.ts", "d.ts"]] } })).toEqual([]);
  });

  it("lists each lowered or removed entry with its old and new value", () => {
    expect(lowered(VIOLATIONS, { "v.ts": 2, "w.ts": 1, "x.ts": 3 }, { "v.ts": 1, "x.ts": 3 })).toEqual([`${VIOLATIONS} v.ts: 2 -> 1`, `${VIOLATIONS} w.ts: 1 -> removed`]);
  });

  it("gives the records, the body and the measures, the regained slack only against a previous run", () => {
    const now = { lengths: new Map([["a.ts", 1900]]), violations: { "v.ts": 2 }, agentFolders: {}, cycles: [["c.ts", "d.ts"]] };
    const result = tighten(records, now, { counts: { [`${VIOLATIONS} v.ts`]: 1 }, cycles: {} });
    expect(result.records).toEqual({ longFiles: { limit: 1500, roles: ["host"], files: { "a.ts": 1900 } }, violations: { "v.ts": 2 }, agentFolders: {}, cycles: [["c.ts", "d.ts"]] });
    expect(result.body.split("\n").filter((line) => line.startsWith("- "))).toEqual([`- ${LONG_FILES} a.ts: 2000 -> 1900`, `- ${holder}: c.ts d.ts`, `- ${VIOLATIONS} v.ts: 1 -> 2`]);
    expect(tighten(records, now).body).not.toContain("Regained");
  });
});

describe("the tighten command line", () => {
  it("takes --measured and --since, and refuses an unknown option, a missing file, or measures written over a record", () => {
    expect(parseOptions(["--measured", "/tmp/now.json", "--since", "/tmp/last.json"], ["/repo/r.json"])).toEqual({ measured: "/tmp/now.json", since: "/tmp/last.json" });
    expect(() => parseOptions(["--measure", "/tmp/now.json"], [])).toThrow("unknown option --measure");
    expect(() => parseOptions(["--since"], [])).toThrow("--since needs a file");
    expect(() => parseOptions(["--measured", "/repo/./r.json"], ["/repo/r.json"])).toThrow("would write over a ratchet record");
  });

  it("writes a record as the records are written, long-files.json's roles on one line", () => {
    expect(recordText({ limit: 1500, roles: ["web", "host"], files: { "a.ts": 2000 } })).toBe('{\n  "limit": 1500,\n  "roles": ["web", "host"],\n  "files": {\n    "a.ts": 2000\n  }\n}\n');
    expect(recordText([["a.ts", "b.ts"]])).toBe('[\n  [\n    "a.ts",\n    "b.ts"\n  ]\n]\n');
  });
});
