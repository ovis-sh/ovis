import { describe, expect, test } from "bun:test";
import { confirmed, creep, EXIT, exitCode, judgeRow, ROUNDS, ROWS, runnerDrift, type Baseline, type Row, type Side } from "./gate.ts";

const side = (busyPct: number, { writesPct = 99, framesPct = 99, failures = 0, rounds = ROUNDS } = {}): Side => ({
  samples: Array.from({ length: rounds }, () => ({ busyPct, writesPct, framesPct })), failures,
});
const row = (scene: string): Row => ROWS.find((each) => each.scene === scene)!;
const judge = (scene: string, base: Side, candidate: Side) => judgeRow(row(scene), { scene, base, candidate });

describe("a row", () => {
  test.each([
    ["15", 50, 54.5, "pass"],
    ["15", 50, 55.5, "regression"],
    ["15", 30, 33.5, "pass"],
    ["1", 14, 15.6, "regression"],
    ["1", 14, 15.3, "pass"],
    ["50/6", 52, 50, "pass"],
  ] as const)("%s panes: %d%% -> %d%% busy is a %s", (scene, base, candidate, kind) => {
    expect(judge(scene, side(base), side(candidate)).kind).toBe(kind);
  });

  test("is not compared where the base did not get its work done", () => {
    expect(judge("15", side(50, { writesPct: 90 }), side(80)).kind).toBe("inconclusive");
    expect(judge("15", side(50, { framesPct: 96 }), side(80)).kind).toBe("inconclusive");
  });

  test("the stress row is reported, never gated", () => {
    expect(judge("50", side(83, { writesPct: 56 }), side(99)).kind).toBe("reported");
  });

  test("a candidate page that fails while the base's does not is a failure, not inconclusive", () => {
    expect(judge("1", side(14), side(14, { failures: 1, rounds: 4 })).kind).toBe("failure");
    expect(judge("1", side(14, { failures: 1, rounds: 4 }), side(14, { failures: 1, rounds: 4 })).kind).toBe("inconclusive");
  });

  test("missing rounds make a row inconclusive", () => {
    expect(judge("15", side(50), side(60, { rounds: 4 })).kind).toBe("inconclusive");
  });

  test("the median decides, not one slow round", () => {
    const candidate: Side = { samples: [50, 51, 49, 90, 50].map((busyPct) => ({ busyPct, writesPct: 99, framesPct: 99 })), failures: 0 };
    expect(judge("15", side(50), candidate).kind).toBe("pass");
  });
});

describe("the confirm pass", () => {
  test("a row that trips once and not again passes", () => {
    expect(confirmed(judge("15", side(50), side(60)), judge("15", side(50), side(51))).kind).toBe("pass");
  });
  test("a row that trips twice is a regression", () => {
    expect(confirmed(judge("15", side(50), side(60)), judge("15", side(50), side(59))).kind).toBe("regression");
  });
  test("a trip with no confirm pass is not a regression", () => {
    expect(confirmed(judge("15", side(50), side(60)), undefined).kind).toBe("inconclusive");
  });
});

describe("the exit", () => {
  const rows = (...kinds: ("pass" | "regression" | "inconclusive" | "failure" | "reported")[]) =>
    kinds.map((kind, i) => ({ scene: String(i), kind, base: null, candidate: null, reason: "" }));
  test("passes, fails on a regression or a failure, and fails an inconclusive run only on main", () => {
    expect(exitCode(rows("pass", "reported"), false)).toBe(EXIT.pass);
    expect(exitCode(rows("pass", "regression"), false)).toBe(EXIT.regression);
    expect(exitCode(rows("regression", "failure"), false)).toBe(EXIT.failure);
    expect(exitCode(rows("pass", "inconclusive"), false)).toBe(EXIT.pass);
    expect(exitCode(rows("pass", "inconclusive"), true)).toBe(EXIT.inconclusive);
  });
});

describe("the baseline guards", () => {
  const baseline: Baseline = { fingerprint: { cpu: "Intel(R) Xeon(R) Processor", cpus: 4, chromeMajor: 157 }, busyPct: { "1": 13.7, "15": 58.4, "50/6": 52.6 } };
  const same = baseline.fingerprint;
  const other = { ...same, chromeMajor: 158 };

  test("a base side far from the record on the same runner class is drift; another class is not judged", () => {
    expect(runnerDrift(baseline, same, { "1": 14, "15": 58, "50/6": 53 })).toEqual([]);
    expect(runnerDrift(baseline, same, { "1": 14, "15": 70, "50/6": 53 })).toHaveLength(1);
    expect(runnerDrift(baseline, other, { "1": 30, "15": 90, "50/6": 90 })).toEqual([]);
  });

  test("main more than 10% over the record is creep", () => {
    expect(creep(baseline, same, { "1": 14.5, "15": 63, "50/6": 55 })).toEqual([]);
    expect(creep(baseline, same, { "1": 14.5, "15": 65, "50/6": 55 })).toEqual(["15: main measures 65.0% busy, recorded 58.4%"]);
  });
});
