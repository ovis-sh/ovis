/**
 * The render bench's rules: the base and the candidate are measured in the same job,
 * interleaved, and a row is compared only where the base side got all its work done. The committed baseline guards the
 * runner (is it the machine the baseline came from, and does it measure as it did) and catches creep on main.
 */
export const ROUNDS = 5;
/** a row is a slowdown when the candidate's busy share is this many times the base's, and past the row's floor */
export const REGRESSION_FACTOR = 1.1;
/** the base must deliver this share of its scheduled writes and frames, or the row is saturated and says nothing */
export const MIN_WRITES_PCT = 95;
export const MIN_FRAMES_PCT = 97;
/** on the baseline's own runner class the base side must measure within this share of the recorded numbers */
export const GUARD_TOLERANCE = 0.15;
/** main fails when a gated row is this much over the recorded baseline */
export const CREEP_TOLERANCE = 0.1;

export interface Row {
  /** "<panes>" or "<panes>/<stride>", as the harness names a scene */
  readonly scene: string;
  /** points the busy share must also grow by; null: measured and reported, never gated */
  readonly floor: number | null;
}

export const ROWS: readonly Row[] = [
  { scene: "1", floor: 1.5 },
  { scene: "15", floor: 4 },
  { scene: "50/6", floor: 4 },
  { scene: "50", floor: null },
];

export interface Sample {
  readonly busyPct: number;
  readonly writesPct: number;
  readonly framesPct: number;
}

export interface Side {
  readonly samples: readonly Sample[];
  /** page runs that threw or timed out */
  readonly failures: number;
}

export interface RowRuns {
  readonly scene: string;
  readonly base: Side;
  readonly candidate: Side;
}

export type RowKind = "pass" | "regression" | "inconclusive" | "failure" | "reported";

export interface RowVerdict {
  readonly scene: string;
  readonly kind: RowKind;
  readonly base: number | null;
  readonly candidate: number | null;
  readonly reason: string;
}

export function median(values: readonly number[]): number | null {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
  return finite.length === 0 ? null : finite[Math.floor(finite.length / 2)]!;
}

const busy = (side: Side) => median(side.samples.map((sample) => sample.busyPct));

export function judgeRow(row: Row, runs: RowRuns): RowVerdict {
  const base = busy(runs.base);
  const candidate = busy(runs.candidate);
  const verdict = (kind: RowKind, reason: string): RowVerdict => ({ scene: row.scene, kind, base, candidate, reason });
  if (runs.candidate.failures > 0 && runs.base.failures === 0) return verdict("failure", `the candidate's page failed ${runs.candidate.failures} time(s) and the base's did not`);
  if (runs.base.failures > 0 || runs.base.samples.length < ROUNDS || runs.candidate.samples.length < ROUNDS) {
    return verdict("inconclusive", "missing samples");
  }
  const writes = median(runs.base.samples.map((sample) => sample.writesPct))!;
  const frames = median(runs.base.samples.map((sample) => sample.framesPct))!;
  if (row.floor === null) return verdict("reported", "stress row, never gated");
  if (writes < MIN_WRITES_PCT || frames < MIN_FRAMES_PCT) {
    return verdict("inconclusive", `saturated on this runner: the base delivered ${writes.toFixed(1)}% of its writes and ${frames.toFixed(1)}% of its frames`);
  }
  const slower = candidate! >= base! * REGRESSION_FACTOR && candidate! - base! >= row.floor;
  return verdict(slower ? "regression" : "pass", `${base!.toFixed(1)}% -> ${candidate!.toFixed(1)}% busy`);
}

/** a row is a regression only when it tripped on the first pass and again on its confirm pass */
export function confirmed(first: RowVerdict, again: RowVerdict | undefined): RowVerdict {
  if (first.kind !== "regression") return first;
  if (again === undefined) return { ...first, kind: "inconclusive", reason: "tripped once and was not measured again" };
  return again.kind === "regression" ? again : { ...again, kind: again.kind === "failure" ? "failure" : "pass", reason: `tripped once, not on the confirm pass (${again.reason})` };
}

export const EXIT = { pass: 0, failure: 1, regression: 3, inconclusive: 4 } as const;

/**
 * The job's exit: a candidate-only failure or a confirmed regression fails it; an inconclusive gated row fails only on
 * main (on a PR it is reported and passes, so runner noise does not teach people to rerun a red check).
 */
export function exitCode(rows: readonly RowVerdict[], onMain: boolean): number {
  if (rows.some((row) => row.kind === "failure")) return EXIT.failure;
  if (rows.some((row) => row.kind === "regression")) return EXIT.regression;
  if (onMain && rows.some((row) => row.kind === "inconclusive")) return EXIT.inconclusive;
  return EXIT.pass;
}

export interface Fingerprint {
  readonly cpu: string;
  readonly cpus: number;
  readonly chromeMajor: number;
}

export interface Baseline {
  readonly fingerprint: Fingerprint;
  /** recorded median busy share per scene */
  readonly busyPct: Readonly<Record<string, number>>;
}

export const sameRunnerClass = (a: Fingerprint, b: Fingerprint): boolean => a.cpu === b.cpu && a.cpus === b.cpus && a.chromeMajor === b.chromeMajor;

/** guard 1: on the baseline's runner class, a base side that measures far from the record makes the run inconclusive */
export function runnerDrift(baseline: Baseline, here: Fingerprint, baseMedians: Readonly<Record<string, number | null>>): string[] {
  if (!sameRunnerClass(baseline.fingerprint, here)) return [];
  return ROWS.filter((row) => row.floor !== null).flatMap(({ scene }) => {
    const recorded = baseline.busyPct[scene];
    const measured = baseMedians[scene];
    if (recorded === undefined || measured === null || measured === undefined) return [];
    return Math.abs(measured - recorded) > recorded * GUARD_TOLERANCE ? [`${scene}: base measured ${measured.toFixed(1)}% busy, recorded ${recorded.toFixed(1)}%`] : [];
  });
}

/** guard 2, on a push to main: a gated row this much over the record is creep that each PR alone passed */
export function creep(baseline: Baseline, here: Fingerprint, candidateMedians: Readonly<Record<string, number | null>>): string[] {
  if (!sameRunnerClass(baseline.fingerprint, here)) return [];
  return ROWS.filter((row) => row.floor !== null).flatMap(({ scene }) => {
    const recorded = baseline.busyPct[scene];
    const measured = candidateMedians[scene];
    if (recorded === undefined || measured === null || measured === undefined) return [];
    return measured > recorded * (1 + CREEP_TOLERANCE) ? [`${scene}: main measures ${measured.toFixed(1)}% busy, recorded ${recorded.toFixed(1)}%`] : [];
  });
}

export function table(rows: readonly RowVerdict[]): string {
  const pct = (value: number | null) => (value === null ? "-" : `${value.toFixed(1)}%`);
  return [
    "| Scene | Base busy | Candidate busy | Verdict | Why |",
    "| --- | ---: | ---: | --- | --- |",
    ...rows.map((row) => `| ${row.scene} | ${pct(row.base)} | ${pct(row.candidate)} | ${row.kind} | ${row.reason} |`),
  ].join("\n");
}
