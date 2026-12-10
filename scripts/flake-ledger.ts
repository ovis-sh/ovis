/**
 * The flake ledger: one issue per flaky test, labelled LEDGER_LABEL and an owner lane's label, and one comment per
 * sighting that carries the sighting as a JSON line (test, run, attempt, runner, host type, CPU throttling, memory
 * stalls). It is the one store of flaky tests; nothing else keeps them.
 *   bun scripts/flake-ledger.ts record --repo owner/name --run <id> [--attempt <n>] [--dry-run]
 *       what one CI or soak run of the repository saw (scripts/flake-runs.ts), once that run ended
 *       (.github/workflows/queue-flakes.yml)
 *   bun scripts/flake-ledger.ts week [--repo owner/name] [--days 7]
 *       the sightings of the last days, grouped by test and by host type
 *   bun scripts/flake-ledger.ts daily --repo owner/name [--dry-run]
 *       rewrites the daily report issue: open flakes older than STALE_HOURS with no linked pull request, then the week
 *       (.github/workflows/ci-flakes.yml)
 *   bun scripts/flake-ledger.ts import-log <flakes.log | -> --repo owner/name [--dry-run]
 *   bun scripts/flake-ledger.ts import-issue <number> --repo owner/name [--close] [--dry-run]
 *       fold pr-merge's flakes.log and the old merge queue tracking issue in; run by queue-flakes.yml's dispatch, so
 *       that the workflow's token opens every ledger issue
 *
 * A test is keyed by `<file> > <test>`; a file with more than MAX_TESTS_A_SIGHTING failed tests in one record is one
 * sighting of the file (it crashed or hung, rather than flaked test by test), and a job that failed with no failed file
 * named is keyed by `job: <name>`.
 *
 * Trust: a record is text the run's own code wrote, so where a sighting comes from (run, attempt, event, commit,
 * runner, time) is GitHub's answer, and the record gives only its test and numbers, in their checked shape
 * (scripts/flake-runs.ts). A ledger issue is one the workflow's token opened (BOT), with the label and the key's mark;
 * a sighting is read only from the last marked block of a comment of BOT or a maintainer. A run records the sightings
 * of at most MAX_TESTS_A_RUN tests, the first by name, so that a bad day cannot flood the tracker and a replay of the
 * run writes exactly what is missing; a sighting already on its issue (same test, run and attempt) is not written again.
 * Two runs that open an issue for one test at once both keep the older one, and each closes its own newer one.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gh } from "./ci-flakes.ts";
import { failedFilesInLog, mergeRecords, morePastWarnings, recordsInLog, recordsOf, rerunPasses, resourcesInLog, type Annotation, type Job } from "./flake-runs.ts";
import type { FlakeRecord } from "./queue-flakes.ts";
import type { Resources } from "./runner-resources.ts";

export const LEDGER_LABEL = "flake";
export const OWNER_LABEL = "lane: flakes";
export const BOT = "github-actions[bot]";
export const REPORT_TITLE = "Flake ledger: daily report";
export const STALE_HOURS = 72;
export const MAX_TESTS_A_SIGHTING = 3;
export const MAX_TESTS_A_RUN = 20;
const MAX_LOG_READS = 10;
const MAX_REPORT = 60_000;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_CELL = 160;

export type Source = "ci" | "soak" | "job-rerun" | "pr-merge-log" | "queue-issue";

export interface Sighting {
  readonly test: string;
  readonly file: string | null;
  readonly suite: string;
  /** what the test did when run again: passed (a flake), failed or not-rerun (a soak run's failure), or its job passed rerun */
  readonly retry: "passed" | "failed" | "not-rerun" | "job-rerun";
  /** the failed tests of a file-level sighting, at most 10 of `testCount` */
  readonly tests: readonly string[];
  readonly testCount?: number;
  readonly run: string | null;
  readonly attempt: number | null;
  readonly event: string | null;
  readonly sha: string | null;
  readonly runner: string | null;
  readonly hostType: string;
  readonly throttledPercent: number | null;
  readonly memorySomeSeconds: number | null;
  readonly memoryFullSeconds: number | null;
  readonly memoryScope?: "cgroup" | "host" | null;
  readonly infraSuspect: boolean;
  readonly source: Source;
  readonly at: string;
}

/** Where a sighting was seen, as GitHub says it. */
export interface Origin {
  readonly run: string | null;
  readonly attempt: number | null;
  readonly event: string | null;
  readonly sha: string | null;
  readonly runner: string | null;
  readonly at: string;
}

export function hostType(runner: string | null): string {
  if (runner === null || runner === "") return "unknown";
  if (/^GitHub Actions \d+$/.test(runner)) return "hosted";
  if (/^vm-pen-cc-\d+$/.test(runner)) return "pen-vm";
  if (/ThinkStation-P620/.test(runner)) return "p620";
  if (/System-Product-Name/.test(runner)) return "old-desktop";
  if (/^herdr-ci-ovis-parts-/.test(runner)) return "hosthatch";
  if (/^eamac/.test(runner)) return "eamac";
  if (/winvm/.test(runner)) return "winvm";
  return "other";
}

const fromResources = (resources: Resources | null) => ({
  throttledPercent: resources?.throttledPercent ?? null,
  memorySomeSeconds: resources?.memorySomeSeconds ?? null,
  memoryFullSeconds: resources?.memoryFullSeconds ?? null,
  memoryScope: resources?.memoryScope ?? null,
  infraSuspect: resources?.infraSuspect ?? false,
});

const fromOrigin = (origin: Origin) => ({ ...origin, hostType: hostType(origin.runner) });

/** A record's sightings: one per failed test, or one of the whole file when it named none or more than MAX_TESTS_A_SIGHTING. */
export function sightingsOf(record: FlakeRecord, source: Source, origin: Origin): Sighting[] {
  const base = { file: record.file, suite: record.suite, retry: record.retry, ...fromOrigin(origin), ...fromResources(record.resources), source };
  if (record.tests.length === 0 || record.tests.length > MAX_TESTS_A_SIGHTING) return [{ ...base, test: record.file, tests: record.tests.slice(0, 10), testCount: record.tests.length }];
  return record.tests.map((test) => ({ ...base, test: `${record.file} > ${test}`, tests: [test] }));
}

/**
 * A job that failed and passed when rerun: one sighting per file its log names as failed, or one of the job; a file
 * the failed attempt already recorded (`recorded`) is that record's sighting and is not counted twice.
 */
export function jobRerunSightings(job: Job, log: string, origin: Origin, recorded: ReadonlySet<string> = new Set()): Sighting[] {
  const failed = failedFilesInLog(log);
  const files = failed.filter((file) => !recorded.has(file));
  const base = { suite: "job", retry: "job-rerun" as const, tests: [], ...fromOrigin(origin), ...fromResources(resourcesInLog(log)), source: "job-rerun" as const };
  if (failed.length > 0 && files.length === 0) return [];
  if (files.length === 0 || files.length > MAX_TESTS_A_SIGHTING) return [{ ...base, test: `job: ${job.name}`, file: null }];
  return files.map((file) => ({ ...base, test: file, file }));
}

const MARK = /^<!-- flake-ledger: ([^\s>]+) -->$/m;
const SIGHTING_MARK = "<!-- flake-sighting -->";
export const issueMark = (test: string): string => `<!-- flake-ledger: ${encodeURIComponent(test)} -->`;

/** The test an issue's body keys, read from the mark on a line of its own (a quoted name cannot pass for one). */
export function keyOf(body: string | null): string | null {
  const match = MARK.exec(body ?? "");
  if (!match) return null;
  try { return decodeURIComponent(match[1]!); } catch { return null; }
}

/** Text as a code span: one line, no backtick, at most MAX_CELL characters. */
function code(value: string): string {
  const line = value.replace(/\s+/g, " ").replaceAll("`", "'").trim();
  return `\`${line.length > MAX_CELL ? `${line.slice(0, MAX_CELL - 3)}...` : line}\``;
}

export const issueTitle = (test: string): string => {
  const line = test.replace(/\s+/g, " ").trim();
  return `Flaky: ${line.length > 200 ? `${line.slice(0, 197)}...` : line}`;
};

const OUTCOME = {
  passed: "failed, then passed when run again",
  failed: "failed in a soak run of main, and again when run again",
  "not-rerun": "failed in a soak run of main (not run again)",
  "job-rerun": "failed, and its job passed when rerun",
} as const;

export function issueBody(sighting: Sighting): string {
  return [
    `${code(sighting.test)} ${OUTCOME[sighting.retry]}. It is tracked here: each sighting is a comment below, with its run, runner and the runner's CPU throttling and memory stalls.`,
    "",
    "Fix the race in the test or the app in a pull request of its own that links this issue and waits on the exact state the test needs, never a fixed sleep; close this issue when it merges. A sighting marked infra-suspect ran on a runner throttled over 5% of the time, so the runner may be to blame too.",
    "",
    issueMark(sighting.test),
  ].join("\n");
}

export function commentBody(sighting: Sighting, repo: string): string {
  const runPage = new RegExp(`^https://github\\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/actions/runs/\\d+(?:/attempts/\\d+)?$`);
  const run = sighting.run === null ? "-" : runPage.test(sighting.run) ? sighting.run : code(sighting.run);
  const throttle = sighting.throttledPercent === null ? "CPU throttling not reported" : `CPU throttled ${sighting.throttledPercent}%`;
  const memory = sighting.memorySomeSeconds === null ? "memory stalls not reported" : `${sighting.memoryScope === "host" ? "the host's " : ""}memory stalls ${sighting.memorySomeSeconds}s`;
  const count = sighting.testCount ?? sighting.tests.length;
  return [
    `Seen in ${run} (attempt ${sighting.attempt ?? "-"}, ${sighting.event === null ? "-" : code(sighting.event)}): ${OUTCOME[sighting.retry]}. Runner ${sighting.runner === null ? "-" : code(sighting.runner)} (${sighting.hostType}); as it reported them, ${throttle}; ${memory}.${sighting.infraSuspect ? " **infra-suspect**" : ""}`,
    ...(count > 1 ? ["", `Failed tests: ${sighting.tests.map(code).join(", ")}${count > sighting.tests.length ? `, and ${count - sighting.tests.length} more` : ""}`] : []),
    "",
    SIGHTING_MARK,
    "```json",
    JSON.stringify(sighting),
    "```",
  ].join("\n");
}

export interface IssueComment {
  readonly body: string | null;
  readonly user: { readonly login: string } | null;
  readonly author_association?: string;
}

const trusted = (comment: IssueComment): boolean => comment.user?.login === BOT || TRUSTED.has(comment.author_association ?? "");

// the block commentBody ends a comment with: the mark and the fence on lines of their own, the JSON on one line between
// (JSON keeps a string's line breaks escaped, so text inside it cannot end a line there)
const SIGHTING_BLOCK = new RegExp(`\\n${SIGHTING_MARK}\\n\`\`\`json\\n([^\\n]+)\\n\`\`\`\\s*$`);

/** The sightings an issue's comments carry: the block a comment of the workflow's token or a maintainer ends with. */
export function sightingsIn(comments: readonly IssueComment[]): Sighting[] {
  return comments.filter(trusted).flatMap(({ body }) => {
    const json = SIGHTING_BLOCK.exec(body ?? "")?.[1];
    if (json === undefined) return [];
    try {
      const value = JSON.parse(json) as Sighting;
      return typeof value.test === "string" && typeof value.at === "string" ? [value] : [];
    } catch { return []; }
  });
}

/** One sighting is one test seen in one attempt of one run, whatever the outcome it was written with. */
const sameSighting = (a: Sighting, b: Sighting): boolean => a.test === b.test && a.run === b.run && a.attempt === b.attempt;

export interface LedgerIssue {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly title: string;
  readonly body: string | null;
  readonly created_at: string;
  readonly user: { readonly login: string } | null;
  readonly labels: readonly { readonly name: string }[];
  readonly pull_request?: unknown;
}

/** An issue of the ledger: opened by the workflow's token, labelled, not a pull request, with a key's mark. */
export const owned = (issue: LedgerIssue): boolean =>
  issue.user?.login === BOT && issue.pull_request === undefined && issue.labels.some((label) => label.name === LEDGER_LABEL) && keyOf(issue.body) !== null;

/** Each test's issue: the oldest the ledger owns. */
export function issueByTest(issues: readonly LedgerIssue[]): Map<string, LedgerIssue> {
  const byTest = new Map<string, LedgerIssue>();
  for (const issue of [...issues].filter(owned).sort((a, b) => a.number - b.number)) {
    const test = keyOf(issue.body)!;
    if (!byTest.has(test)) byTest.set(test, issue);
  }
  return byTest;
}

/**
 * The sightings a run records: those of the first `cap` tests by name (all with no cap), each test's in a fixed order,
 * so that the same run gives the same set however often it is recorded; and how many sightings were left out.
 */
export function accepted(sightings: readonly Sighting[], cap = MAX_TESTS_A_RUN): { sightings: Sighting[]; dropped: number } {
  const order = (a: Sighting, b: Sighting): number => a.test.localeCompare(b.test) || (a.run ?? "").localeCompare(b.run ?? "") || (a.attempt ?? 0) - (b.attempt ?? 0) || a.at.localeCompare(b.at);
  const sorted = [...sightings].sort(order);
  const tests = [...new Set(sorted.map((sighting) => sighting.test))].slice(0, cap);
  const kept = sorted.filter((sighting) => tests.includes(sighting.test));
  const unique = kept.filter((sighting, index) => kept.findIndex((other) => sameSighting(other, sighting)) === index);
  return { sightings: unique, dropped: sightings.length - kept.length };
}

/** The sightings an issue does not hold yet. */
export const missing = (sightings: readonly Sighting[], held: readonly Sighting[]): Sighting[] =>
  sightings.filter((sighting) => !held.some((other) => sameSighting(other, sighting)));

const pages = async <T>(path: string): Promise<T[]> => (JSON.parse(await gh(["api", path, "--paginate", "--slurp"])) as T[][]).flat();

export async function ledgerIssues(repo: string): Promise<LedgerIssue[]> {
  return (await pages<LedgerIssue>(`repos/${repo}/issues?labels=${encodeURIComponent(LEDGER_LABEL)}&state=all&creator=${encodeURIComponent(BOT)}&per_page=100`)).filter(owned);
}

const commentsOf = (repo: string, number: number, since?: string): Promise<IssueComment[]> =>
  pages<IssueComment>(`repos/${repo}/issues/${number}/comments?per_page=100${since ? `&since=${since}` : ""}`);

async function ensureLabels(repo: string): Promise<void> {
  const have = new Set((await pages<{ name: string }>(`repos/${repo}/labels?per_page=100`)).map((label) => label.name));
  const wanted = [[LEDGER_LABEL, "d93f0b", "A test that failed and then passed when run again (scripts/flake-ledger.ts)"], [OWNER_LABEL, "c5def5", "Owned by the lane that fixes flaky tests"]];
  for (const [name, color, description] of wanted) {
    if (have.has(name!)) continue;
    // another run may have made it since the list was read
    try { await gh(["api", "-X", "POST", `repos/${repo}/labels`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ name, color, description }) }); }
    catch (error) { if (!/already_exists|HTTP 422/.test(String(error))) throw error; }
  }
}

/**
 * Records `sightings` in the ledger, within the run's cap unless `cap` is null (an import): opens an issue for each new
 * test, keeps the oldest when another run opened one too, reopens a closed one seen again, and comments each sighting
 * its issue lacks. A write is not repeated on a server error (it may have been done), and one that fails does not stop
 * the others; the count of failed writes is returned.
 */
export async function record(repo: string, sightings: readonly Sighting[], options: { dryRun: boolean; cap: number | null }, log: (line: string) => void = console.log): Promise<number> {
  const { sightings: chosen, dropped } = accepted(sightings, options.cap ?? Number.POSITIVE_INFINITY);
  if (dropped > 0) log(`::warning title=Flake ledger cap::${dropped} sightings of tests past the first ${options.cap} by name were not recorded; recording this run again records nothing more.`);
  if (chosen.length === 0) { log("No sighting to record."); return 0; }
  const tests = [...new Set(chosen.map((sighting) => sighting.test))];
  let byTest = issueByTest(await ledgerIssues(repo));
  const fresh = tests.filter((test) => !byTest.has(test));
  if (options.dryRun) {
    for (const test of fresh) log(`Would open an issue for ${test}`);
    for (const test of tests.filter((name) => byTest.has(name))) log(`Would comment on #${byTest.get(test)!.number} (${test})`);
    return 0;
  }
  let failures = 0;
  const attempt = async (what: string, write: () => Promise<void>): Promise<void> => {
    try { await write(); } catch (error) { failures++; log(`::warning title=Flake ledger write failed::${what}: ${error instanceof Error ? error.message : String(error)}`); }
  };
  const opened = new Map<string, number>();
  if (fresh.length > 0) {
    await attempt("labels", () => ensureLabels(repo));
    for (const test of fresh) {
      const first = chosen.find((sighting) => sighting.test === test)!;
      await attempt(`open an issue for ${test}`, async () => {
        const { number } = JSON.parse(await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"], { attempts: 1, input: JSON.stringify({ title: issueTitle(test), body: issueBody(first), labels: [LEDGER_LABEL, OWNER_LABEL] }) })) as { number: number };
        opened.set(test, number);
        log(`Opened #${number} for ${test}`);
      });
    }
    // another run may have opened one for the same test meanwhile: the oldest stays, a newer one this run opened is closed
    byTest = issueByTest(await ledgerIssues(repo));
    for (const [test, number] of opened) {
      const kept = byTest.get(test);
      if (kept === undefined || kept.number === number) continue;
      await attempt(`close #${number}`, async () => {
        await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${number}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "closed", state_reason: "not_planned", body: `${issueBody(chosen.find((sighting) => sighting.test === test)!)}\n\nOpened at the same time as #${kept.number}, which tracks this test.` }) });
        log(`Closed #${number}, a twin of #${kept.number}`);
      });
    }
  }
  for (const test of tests) {
    const issue = byTest.get(test);
    if (issue === undefined) continue;
    const want = missing(chosen.filter((sighting) => sighting.test === test), opened.get(test) === issue.number ? [] : sightingsIn(await commentsOf(repo, issue.number)));
    if (want.length === 0) continue;
    if (issue.state === "closed") {
      await attempt(`reopen #${issue.number}`, async () => {
        await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${issue.number}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "open" }) });
        log(`Reopened #${issue.number}: ${test} was seen again`);
      });
    }
    for (const sighting of want) {
      await attempt(`comment on #${issue.number}`, async () => {
        await gh(["api", "-X", "POST", `repos/${repo}/issues/${issue.number}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: commentBody(sighting, repo) }) });
        log(`Commented on #${issue.number}: ${test}`);
      });
    }
  }
  return failures;
}

interface RunInfo {
  readonly id: number;
  readonly name: string;
  readonly event: string;
  readonly head_sha: string;
  readonly head_branch: string | null;
  readonly repository: { readonly full_name: string };
  readonly head_repository: { readonly full_name: string } | null;
}

/**
 * What one run of the repository saw: its jobs' records and, from its second attempt on, its jobs that passed rerun;
 * `skipped` counts the jobs whose warnings or logs could not be read (the others are still recorded).
 */
export async function runSightings(repo: string, runId: string, attempt: number, log: (line: string) => void = console.log): Promise<{ sightings: Sighting[]; skipped: number }> {
  const run = JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${runId}`])) as RunInfo;
  // a fork's run writes nothing into the ledger: its warnings and logs are text anyone could have written
  if (run.head_repository?.full_name !== repo || run.repository.full_name !== repo) return { sightings: [], skipped: 0 };
  // a soak run is main's only (.github/workflows/soak.yml)
  const soak = run.name === "Soak";
  if (soak && (run.head_branch !== "main" || run.event !== "workflow_dispatch")) return { sightings: [], skipped: 0 };
  const source: Source = soak ? "soak" : "ci";
  const jobsOf = async (n: number): Promise<Job[]> => (JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${runId}/attempts/${n}/jobs?per_page=100`, "--paginate", "--slurp"])) as { jobs: Job[] }[]).flatMap((page) => page.jobs);
  const origin = (job: Job, n: number): Origin => ({
    run: `https://github.com/${repo}/actions/runs/${runId}/attempts/${n}`, attempt: n, event: run.event, sha: run.head_sha, runner: job.runner_name,
    at: job.completed_at ?? new Date().toISOString(),
  });
  let logReads = 0;
  const jobLog = async (job: Job): Promise<string | null> => {
    if (logReads >= MAX_LOG_READS) return null;
    logReads++;
    return gh(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]);
  };
  const jobRecords = async (job: Job): Promise<FlakeRecord[]> => {
    const annotations = (JSON.parse(await gh(["api", `repos/${repo}/check-runs/${job.id}/annotations?per_page=100`, "--paginate", "--slurp"])) as Annotation[][]).flat();
    if (morePastWarnings(annotations)) {
      const text = await jobLog(job);
      if (text !== null) return mergeRecords(recordsInLog(text).records);
    }
    return mergeRecords(annotations.flatMap((annotation) => recordsOf(annotation).records));
  };
  const sightings: Sighting[] = [];
  let skipped = 0;
  const current = await jobsOf(attempt);
  for (const job of current) {
    try { sightings.push(...(await jobRecords(job)).flatMap((record) => sightingsOf(record, source, origin(job, attempt)))); }
    catch (error) { skipped++; log(`Job ${job.id} (${job.name}) could not be read: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (attempt > 1) {
    for (const job of rerunPasses(await jobsOf(attempt - 1), current)) {
      try {
        const recorded = new Set((await jobRecords(job)).map((record) => record.file));
        const text = await jobLog(job);
        if (text !== null) sightings.push(...jobRerunSightings(job, text, origin(job, attempt - 1), recorded));
        else skipped++;
      } catch (error) { skipped++; log(`Job ${job.id} (${job.name}) of attempt ${attempt - 1} could not be read: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  return { sightings, skipped };
}

/** pr-merge's flakes.log, a line per job it reran: time, repository, run, attempt, job, file:line or -, head. */
export function logSightings(log: string, repo: string, repos: readonly string[]): Sighting[] {
  return log.split("\n").flatMap((line) => {
    const [at, from, run, attempt, job, place, sha] = line.split("\t");
    if (!at || !from || !run || !job || !repos.includes(from) || !/^\d+$/.test(run) || Number.isNaN(Date.parse(at))) return [];
    const file = place && place !== "-" ? place.replace(/:\d+$/, "") : null;
    const n = attempt && /^\d+$/.test(attempt) ? Number(attempt) : null;
    return [{
      test: file ?? `job: ${job}`, file, suite: "job", retry: "job-rerun" as const, tests: [], run: `https://github.com/${repo}/actions/runs/${run}${n ? `/attempts/${n}` : ""}`,
      attempt: n, event: null, sha: sha || null, runner: null, hostType: "unknown",
      throttledPercent: null, memorySomeSeconds: null, memoryFullSeconds: null, memoryScope: null, infraSuspect: false, source: "pr-merge-log" as const, at,
    }];
  });
}

const LEGACY_MARK = /^<!-- queue-flake: ([^\s>]+) -->$/m;

/**
 * The old tracking issue's comments, one a test the first time the merge queue saw it, back to sightings: the test by
 * the comment's own key mark (exact, where its text cut or changed the name), from the workflow's token or a
 * maintainer, and a crashed file's tests of one run as one sighting, as sightingsOf makes it.
 */
export function queueIssueSightings(comments: readonly (IssueComment & { readonly created_at: string })[], repo: string): Sighting[] {
  const entries = comments.filter(trusted).flatMap(({ body, created_at }) => {
    const text = body ?? "";
    const mark = LEGACY_MARK.exec(text)?.[1];
    if (mark === undefined) return [];
    let key: string;
    try { key = decodeURIComponent(mark); } catch { return []; }
    const split = key.indexOf(" > ");
    const file = split < 0 ? key : key.slice(0, split);
    const suite = /^`[^`]+` \((unit|integration|browser)\)/.exec(text)?.[1] ?? "unit";
    const run = /^- Run: (https:\/\/github\.com\/\S+)$/m.exec(text)?.[1] ?? null;
    const runner = /^- Runner: `([^`]*)`/m.exec(text)?.[1] ?? null;
    return [{ file, suite, test: split < 0 ? null : key.slice(split + 3), run, runner, at: created_at }];
  });
  const grouped = new Map<string, typeof entries>();
  for (const entry of entries) grouped.set(`${entry.file}\n${entry.run}`, [...(grouped.get(`${entry.file}\n${entry.run}`) ?? []), entry]);
  return [...grouped.values()].flatMap((group) => {
    const first = group[0]!;
    const n = /\/attempts\/(\d+)$/.exec(first.run ?? "")?.[1];
    const record: FlakeRecord = {
      suite: first.suite as FlakeRecord["suite"], file: first.file, tests: group.flatMap((entry) => (entry.test === null ? [] : [entry.test])), retry: "passed",
      run: first.run, attempt: n ? Number(n) : null, event: "merge_group", sha: null, runner: first.runner, job: null, resources: null,
    };
    const run = first.run !== null && first.run.startsWith(`https://github.com/${repo}/actions/runs/`) ? first.run : null;
    return sightingsOf(record, "queue-issue", { run, attempt: n ? Number(n) : null, event: "merge_group", sha: null, runner: first.runner, at: first.at });
  });
}

export interface Grouped {
  readonly key: string;
  readonly sightings: number;
  readonly infraSuspect: number;
  readonly others: readonly string[];
}

/** The sightings since `since`, grouped by test (with the host types each was seen on) and by host type (with its tests). */
export function weekGroups(sightings: readonly Sighting[], since: string): { byTest: Grouped[]; byHost: Grouped[] } {
  const recent = sightings.filter((sighting) => sighting.at >= since);
  const group = (key: (sighting: Sighting) => string, other: (sighting: Sighting) => string): Grouped[] => {
    const map = new Map<string, Sighting[]>();
    for (const sighting of recent) map.set(key(sighting), [...(map.get(key(sighting)) ?? []), sighting]);
    return [...map].map(([name, list]) => ({ key: name, sightings: list.length, infraSuspect: list.filter((s) => s.infraSuspect).length, others: [...new Set(list.map(other))].sort() }))
      .sort((a, b) => b.sightings - a.sightings || a.key.localeCompare(b.key));
  };
  return { byTest: group((s) => s.test, (s) => s.hostType), byHost: group((s) => s.hostType, (s) => s.test) };
}

export interface Stale {
  readonly number: number;
  readonly test: string;
  readonly openedAt: string;
  readonly owner: string;
}

/** Open ledger issues opened (or last reopened) more than STALE_HOURS before `now` that no pull request of the repository has linked since. */
export function staleItems(issues: readonly { readonly issue: LedgerIssue; readonly openedAt: string; readonly linked: boolean }[], now: number): Stale[] {
  return issues.filter(({ issue, openedAt, linked }) => issue.state === "open" && !linked && now - Date.parse(openedAt) > STALE_HOURS * 3_600_000)
    .map(({ issue, openedAt }) => ({ number: issue.number, test: keyOf(issue.body) ?? issue.title, openedAt, owner: issue.labels.map((label) => label.name).find((name) => name.startsWith("lane:")) ?? "-" }))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

interface TimelineEvent {
  readonly event: string;
  readonly created_at?: string;
  readonly source?: { readonly issue?: { readonly state: string; readonly repository_url?: string; readonly pull_request?: { readonly merged_at: string | null } } };
}

/**
 * When the issue was last opened, and whether a pull request of `repo` that is open or merged has referred to it since
 * then: a mention from another repository, or the fix of an earlier time it was open, does not count.
 */
export function openedAndLinked(issue: LedgerIssue, timeline: readonly TimelineEvent[], repo: string): { openedAt: string; linked: boolean } {
  const reopened = timeline.filter((event) => event.event === "reopened" && event.created_at).map((event) => event.created_at!).sort().at(-1);
  const openedAt = reopened ?? issue.created_at;
  const linked = timeline.some((event) => event.event === "cross-referenced" && (event.created_at ?? "") >= openedAt
    && event.source?.issue?.pull_request !== undefined && event.source.issue.repository_url === `https://api.github.com/repos/${repo}`
    && (event.source.issue.state === "open" || Boolean(event.source.issue.pull_request.merged_at)));
  return { openedAt, linked };
}

const cell = (value: string): string => code(value).replaceAll("|", "\\|");

/** The daily report, its rows cut until it fits MAX_REPORT characters, with what was left out counted. */
export function reportBody(stale: readonly Stale[], groups: ReturnType<typeof weekGroups>, repo: string, days: number, until: string): string {
  const render = (rows: number): string => {
    const table = (list: readonly Grouped[], head: string, other: string): string[] => list.length === 0 ? ["None."] : [
      `| ${head} | Sightings | Infra-suspect | ${other} |`, "|---|---:|---:|---|",
      ...list.slice(0, rows).map((row) => `| ${cell(row.key)} | ${row.sightings} | ${row.infraSuspect} | ${row.others.slice(0, 8).map(cell).join(", ")}${row.others.length > 8 ? ` and ${row.others.length - 8} more` : ""} |`),
      ...(list.length > rows ? ["", `${list.length - rows} more rows; \`bun scripts/flake-ledger.ts week\` lists them all.`] : []),
    ];
    return [
      "<!-- Written by .github/workflows/ci-flakes.yml (scripts/flake-ledger.ts daily) once a day: edits here are replaced. -->",
      `The flake ledger (issues labelled \`${LEDGER_LABEL}\` that the workflow opened) on ${until}.`,
      "",
      `### Open flakes older than ${STALE_HOURS} hours with no linked pull request: ${stale.length}`,
      "",
      ...(stale.length === 0 ? ["None."] : ["| Issue | Test | Owner | Open since |", "|---|---|---|---|", ...stale.slice(0, rows).map((item) => `| [#${item.number}](https://github.com/${repo}/issues/${item.number}) | ${cell(item.test)} | ${cell(item.owner)} | ${item.openedAt} |`)]),
      ...(stale.length > rows ? ["", `${stale.length - rows} more; the issues labelled \`${LEDGER_LABEL}\` list them all.`] : []),
      "",
      `### The last ${days} days by test`,
      "",
      ...table(groups.byTest, "Test", "Host types"),
      "",
      `### The last ${days} days by host type`,
      "",
      ...table(groups.byHost, "Host type", "Tests"),
    ].join("\n");
  };
  for (const rows of [100, 50, 25, 10, 5]) {
    const body = render(rows);
    if (body.length <= MAX_REPORT) return body;
  }
  return render(0);
}

async function loadSightings(repo: string, issues: readonly LedgerIssue[], since: string): Promise<Sighting[]> {
  const all: Sighting[] = [];
  for (const issue of issues) all.push(...sightingsIn(await commentsOf(repo, issue.number, since)));
  return all;
}

const defaultRepo = async (): Promise<string> => (await gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).trim();

async function main(): Promise<void> {
  const [command, argument] = process.argv.slice(2);
  const { values } = parseArgs({
    args: process.argv.slice(argument && !argument.startsWith("--") ? 4 : 3),
    options: { repo: { type: "string" }, run: { type: "string" }, attempt: { type: "string", default: "1" }, days: { type: "string", default: "7" }, close: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false } },
  });
  const repo = values.repo ?? await defaultRepo();
  const dryRun = values["dry-run"];
  const days = Number(values.days);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const finish = (failures: number): void => { if (failures > 0) { console.error(`${failures} ledger writes failed`); process.exitCode = 1; } };
  switch (command) {
    case "record": {
      if (!values.run || !/^\d+$/.test(values.run) || !/^\d+$/.test(values.attempt)) throw new Error("Usage: bun scripts/flake-ledger.ts record --repo owner/name --run <id> [--attempt <n>] [--dry-run]");
      const { sightings, skipped } = await runSightings(repo, values.run, Number(values.attempt));
      console.log(`Run ${values.run}, attempt ${values.attempt}: ${sightings.length} sightings${skipped > 0 ? `, ${skipped} jobs not read` : ""}.`);
      finish(await record(repo, sightings, { dryRun, cap: MAX_TESTS_A_RUN }) + skipped);
      return;
    }
    case "week": {
      const groups = weekGroups(await loadSightings(repo, await ledgerIssues(repo), since), since);
      console.log(`Flaky tests seen since ${since}, by test:`);
      for (const row of groups.byTest) console.log(`  ${String(row.sightings).padStart(4)}  ${row.key}  [${row.others.join(", ")}]${row.infraSuspect > 0 ? `  (${row.infraSuspect} infra-suspect)` : ""}`);
      console.log("By host type:");
      for (const row of groups.byHost) console.log(`  ${String(row.sightings).padStart(4)}  ${row.key}  (${row.others.length} tests${row.infraSuspect > 0 ? `, ${row.infraSuspect} infra-suspect` : ""})`);
      return;
    }
    case "daily": {
      const issues = await ledgerIssues(repo);
      const states: { issue: LedgerIssue; openedAt: string; linked: boolean }[] = [];
      for (const issue of issues.filter((candidate) => candidate.state === "open")) {
        states.push({ issue, ...openedAndLinked(issue, await pages<TimelineEvent>(`repos/${repo}/issues/${issue.number}/timeline?per_page=100`), repo) });
      }
      const body = reportBody(staleItems(states, Date.now()), weekGroups(await loadSightings(repo, issues, since), since), repo, days, new Date().toISOString());
      const open = await pages<{ number: number; title: string; user: { login: string } | null; pull_request?: unknown }>(`repos/${repo}/issues?state=open&per_page=100&creator=${encodeURIComponent(BOT)}`);
      const report = open.filter((issue) => issue.pull_request === undefined && issue.title === REPORT_TITLE && issue.user?.login === BOT).map((issue) => issue.number).sort((a, b) => a - b)[0];
      if (dryRun) { console.log(`Would ${report === undefined ? "create" : `replace the body of #${report} with`}:\n${body}`); return; }
      if (report === undefined) await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ title: REPORT_TITLE, body }) });
      else await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${report}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body }) });
      console.log(`Daily report written${report === undefined ? "" : ` to #${report}`}.`);
      return;
    }
    case "import-log": {
      if (!argument) throw new Error("Usage: bun scripts/flake-ledger.ts import-log <flakes.log | -> --repo owner/name [--dry-run]");
      const text = argument === "-" ? await new Response(Bun.stdin.stream()).text() : readFileSync(argument, "utf8");
      // the repository was renamed from devswha/ovis: its older lines are this repository's own runs
      const sightings = logSightings(text, repo, [repo, "devswha/ovis"]);
      console.log(`${sightings.length} sightings in the log.`);
      finish(await record(repo, sightings, { dryRun, cap: null }));
      return;
    }
    case "import-issue": {
      if (!argument || !/^\d+$/.test(argument)) throw new Error("Usage: bun scripts/flake-ledger.ts import-issue <number> --repo owner/name [--close] [--dry-run]");
      const sightings = queueIssueSightings(await pages(`repos/${repo}/issues/${argument}/comments?per_page=100`), repo);
      console.log(`${sightings.length} sightings in #${argument}.`);
      const failures = await record(repo, sightings, { dryRun, cap: null });
      finish(failures);
      if (values.close && failures === 0 && !dryRun) {
        await gh(["api", "-X", "POST", `repos/${repo}/issues/${argument}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: `Folded into the flake ledger: one issue per flaky test, labelled \`${LEDGER_LABEL}\` (scripts/flake-ledger.ts). New sightings go there.` }) });
        await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${argument}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "closed", state_reason: "completed" }) });
        console.log(`Closed #${argument}.`);
      }
      return;
    }
    default:
      throw new Error("Usage: bun scripts/flake-ledger.ts record | week | daily | import-log | import-issue (see the comment at the top of scripts/flake-ledger.ts)");
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
