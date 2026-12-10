/**
 * The flake ledger: one issue per flaky test, labelled LEDGER_LABEL and an owner lane's label, and one comment per
 * sighting that carries the sighting as a JSON line (test, run, attempt, runner, host type, CPU throttling, memory
 * stalls). It is the one store of flaky tests; nothing else keeps them.
 *   bun scripts/flake-ledger.ts record --repo owner/name --run <id> [--attempt <n>] [--dry-run]
 *       what one CI or soak run of the repository saw (scripts/flake-runs.ts), once that run ended
 *       (.github/workflows/queue-flakes.yml)
 *   bun scripts/flake-ledger.ts week [--repo owner/name] [--days 7]
 *   bun scripts/flake-ledger.ts soak [--repo owner/name] [--days 7]
 *       soak runs of main a day, and the flaky tests the soak saw first, a day
 *       the sightings of the last days, grouped by test and by host type
 *   bun scripts/flake-ledger.ts daily --repo owner/name [--dry-run]
 *       rewrites the daily report issue: open flakes older than STALE_HOURS with no linked pull request, then the week
 *       (.github/workflows/ci-flakes.yml)
 *   bun scripts/flake-ledger.ts import-log <flakes.log> --repo owner/name [--dry-run]
 *   bun scripts/flake-ledger.ts import-issue <number> --repo owner/name [--dry-run]
 *       folds pr-merge's flakes.log and the old merge queue tracking issue in
 *
 * A test is keyed by `<file> > <test>`; a file with more than MAX_TESTS_A_SIGHTING failed tests in one run is one
 * sighting of the file (it crashed or hung, rather than flaked test by test), and a job that failed with no failed file
 * named is keyed by `job: <name>`. An issue is found by the key in its body, among issues with the label, which only the
 * repository's maintainers can set; a sighting is counted only from a comment of the workflow's token or a maintainer.
 * A closed issue that is seen again is reopened. A run writes at most MAX_NEW_ISSUES issues and MAX_COMMENTS comments,
 * so a bad day cannot flood the tracker, and the same sighting (test, run, attempt) is never commented twice.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gh } from "./ci-flakes.ts";
import { failedFilesInLog, morePastWarnings, recordsInLog, recordsOf, rerunPasses, resourcesInLog, type Annotation, type Job } from "./flake-runs.ts";
import type { FlakeRecord } from "./queue-flakes.ts";
import type { Resources } from "./runner-resources.ts";

export const LEDGER_LABEL = "flake";
export const OWNER_LABEL = "lane: flakes";
export const BOT = "github-actions[bot]";
export const REPORT_TITLE = "Flake ledger: daily report";
export const STALE_HOURS = 72;
export const MAX_TESTS_A_SIGHTING = 3;
export const MAX_NEW_ISSUES = 10;
export const MAX_COMMENTS = 40;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_CELL = 160;

export type Source = "ci" | "soak" | "job-rerun" | "pr-merge-log" | "queue-issue";

export interface Sighting {
  readonly test: string;
  readonly file: string | null;
  readonly suite: string;
  /** what the test did when run again: passed (a flake), failed (a soak run's failure), or a job rerun that passed */
  readonly retry: "passed" | "failed" | "job-rerun";
  readonly tests: readonly string[];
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

/** A record's sightings: one per failed test, or one of the whole file when it named none or more than MAX_TESTS_A_SIGHTING. */
export function sightingsOf(record: FlakeRecord, source: Source, at: string): Sighting[] {
  const base = {
    file: record.file, suite: record.suite, retry: record.retry, run: record.run, attempt: record.attempt, event: record.event,
    sha: record.sha, runner: record.runner, hostType: hostType(record.runner), ...fromResources(record.resources), source, at,
  };
  if (record.tests.length === 0 || record.tests.length > MAX_TESTS_A_SIGHTING) return [{ ...base, test: record.file, tests: record.tests }];
  return record.tests.map((test) => ({ ...base, test: `${record.file} > ${test}`, tests: [test] }));
}

/** A job that failed and passed when rerun: one sighting per file its log names as failed, or one of the job. */
export function jobRerunSightings(job: Job, log: string, run: string, attempt: number, event: string | null, sha: string | null, at: string): Sighting[] {
  const files = failedFilesInLog(log);
  const base = {
    suite: "job", retry: "job-rerun" as const, tests: [], run, attempt, event, sha, runner: job.runner_name,
    hostType: hostType(job.runner_name), ...fromResources(resourcesInLog(log)), source: "job-rerun" as const, at,
  };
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

export function issueBody(sighting: Sighting): string {
  return [
    `${code(sighting.test)} failed and then passed when run again${sighting.suite === "job" ? " (its job, rerun)" : ""}. It is tracked here: each sighting is a comment below, with its run, runner and the runner's CPU throttling and memory stalls.`,
    "",
    "Fix the race in the test or the app in a pull request of its own that links this issue and waits on the exact state the test needs, never a fixed sleep; close this issue when it merges. A sighting marked infra-suspect ran on a runner throttled over 5% of the time, so the runner may be to blame too.",
    "",
    issueMark(sighting.test),
  ].join("\n");
}

const RUN_PAGE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(?:\/attempts\/\d+)?$/;

export function commentBody(sighting: Sighting): string {
  const run = sighting.run === null ? "-" : RUN_PAGE.test(sighting.run) ? sighting.run : code(sighting.run);
  const throttle = sighting.throttledPercent === null ? "CPU throttling not reported" : `CPU throttled ${sighting.throttledPercent}%`;
  const memory = sighting.memorySomeSeconds === null ? "memory stalls not reported" : `${sighting.memoryScope === "host" ? "the host's " : ""}memory stalls ${sighting.memorySomeSeconds}s`;
  const retry = { passed: "passed when run again", failed: "failed when run again too (a soak run)", "job-rerun": "its job passed when rerun" }[sighting.retry];
  return [
    `Seen in ${run} (attempt ${sighting.attempt ?? "-"}, ${sighting.event ?? "-"}): ${retry}. Runner ${sighting.runner === null ? "-" : code(sighting.runner)} (${sighting.hostType}); as it reported them, ${throttle}; ${memory}.${sighting.infraSuspect ? " **infra-suspect**" : ""}`,
    ...(sighting.tests.length > 1 ? ["", `Failed tests: ${sighting.tests.slice(0, 10).map(code).join(", ")}${sighting.tests.length > 10 ? `, and ${sighting.tests.length - 10} more` : ""}`] : []),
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

/** The sightings an issue's comments carry: only comments of the workflow's token or a maintainer count. */
export function sightingsIn(comments: readonly IssueComment[]): Sighting[] {
  return comments.filter(trusted).flatMap(({ body }) => {
    const text = body ?? "";
    if (!text.includes(SIGHTING_MARK)) return [];
    const json = /```json\n(.+)\n```/.exec(text.slice(text.indexOf(SIGHTING_MARK)))?.[1];
    if (json === undefined) return [];
    try {
      const value = JSON.parse(json) as Sighting;
      return typeof value.test === "string" && typeof value.at === "string" ? [value] : [];
    } catch { return []; }
  });
}

const sameSighting = (a: Sighting, b: Sighting): boolean => a.test === b.test && a.run === b.run && a.attempt === b.attempt && a.retry === b.retry;

export interface LedgerIssue {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly title: string;
  readonly body: string | null;
  readonly created_at: string;
  readonly labels: readonly { readonly name: string }[];
  readonly pull_request?: unknown;
}

export type Write =
  | { readonly kind: "create"; readonly test: string; readonly title: string; readonly body: string; readonly labels: readonly string[]; readonly comments: readonly string[] }
  | { readonly kind: "reopen"; readonly number: number; readonly test: string }
  | { readonly kind: "comment"; readonly number: number; readonly test: string; readonly body: string };

/**
 * What recording `sightings` writes, given the ledger's issues and the sightings already on them: a new issue per new
 * test, a reopen per closed one seen again, a comment per sighting not commented yet, within the run's caps.
 */
export function planWrites(sightings: readonly Sighting[], issues: readonly LedgerIssue[], seen: ReadonlyMap<number, readonly Sighting[]>): { writes: Write[]; dropped: number } {
  const byTest = new Map<string, LedgerIssue>();
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    const test = keyOf(issue.body);
    if (test !== null && issue.pull_request === undefined && issue.labels.some((label) => label.name === LEDGER_LABEL) && !byTest.has(test)) byTest.set(test, issue);
  }
  const writes: Write[] = [];
  const created = new Map<string, Sighting[]>();
  const done: Sighting[] = [];
  let comments = 0;
  let dropped = 0;
  for (const sighting of sightings) {
    const issue = byTest.get(sighting.test);
    const already = [...(issue ? seen.get(issue.number) ?? [] : []), ...done];
    if (already.some((other) => sameSighting(other, sighting))) continue;
    if (comments >= MAX_COMMENTS) { dropped++; continue; }
    if (issue === undefined) {
      const fresh = created.get(sighting.test);
      if (fresh === undefined && created.size >= MAX_NEW_ISSUES) { dropped++; continue; }
      created.set(sighting.test, [...(fresh ?? []), sighting]);
    } else {
      if (issue.state === "closed" && !writes.some((write) => write.kind === "reopen" && write.number === issue.number)) writes.push({ kind: "reopen", number: issue.number, test: sighting.test });
      writes.push({ kind: "comment", number: issue.number, test: sighting.test, body: commentBody(sighting) });
    }
    done.push(sighting);
    comments++;
  }
  for (const [test, list] of created) {
    writes.push({ kind: "create", test, title: issueTitle(test), body: issueBody(list[0]!), labels: [LEDGER_LABEL, OWNER_LABEL], comments: list.map(commentBody) });
  }
  return { writes, dropped };
}

const pages = async <T>(path: string): Promise<T[]> => (JSON.parse(await gh(["api", path, "--paginate", "--slurp"])) as T[][]).flat();

export async function ledgerIssues(repo: string): Promise<LedgerIssue[]> {
  return pages<LedgerIssue>(`repos/${repo}/issues?labels=${encodeURIComponent(LEDGER_LABEL)}&state=all&per_page=100`);
}

const commentsOf = (repo: string, number: number, since?: string): Promise<IssueComment[]> =>
  pages<IssueComment>(`repos/${repo}/issues/${number}/comments?per_page=100${since ? `&since=${since}` : ""}`);

async function ensureLabels(repo: string): Promise<void> {
  const have = new Set((await pages<{ name: string }>(`repos/${repo}/labels?per_page=100`)).map((label) => label.name));
  const wanted = [[LEDGER_LABEL, "d93f0b", "A test that failed and then passed when run again (scripts/flake-ledger.ts)"], [OWNER_LABEL, "c5def5", "Owned by the lane that fixes flaky tests"]];
  for (const [name, color, description] of wanted) {
    if (!have.has(name!)) await gh(["api", "-X", "POST", `repos/${repo}/labels`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ name, color, description }) });
  }
}

/** Records `sightings` in the ledger. A write is not repeated on a server error: it may have been done. */
export async function record(repo: string, sightings: readonly Sighting[], dryRun: boolean, log: (line: string) => void = console.log): Promise<void> {
  if (sightings.length === 0) { log("No sighting to record."); return; }
  const issues = await ledgerIssues(repo);
  const wanted = new Set(sightings.map((sighting) => sighting.test));
  const seen = new Map<number, Sighting[]>();
  for (const issue of issues) {
    const test = keyOf(issue.body);
    if (test !== null && wanted.has(test)) seen.set(issue.number, sightingsIn(await commentsOf(repo, issue.number)));
  }
  const { writes, dropped } = planWrites(sightings, issues, seen);
  if (dropped > 0) log(`::warning title=Flake ledger cap::${dropped} sightings past this run's caps (${MAX_NEW_ISSUES} new issues, ${MAX_COMMENTS} comments) were not recorded.`);
  if (dryRun) {
    for (const write of writes) log(`Would ${write.kind} ${write.kind === "create" ? `"${write.title}" with ${write.comments.length} sightings` : `#${write.number}`} (${write.test})`);
    return;
  }
  if (writes.some((write) => write.kind === "create")) await ensureLabels(repo);
  for (const write of writes) {
    switch (write.kind) {
      case "create": {
        const { number } = JSON.parse(await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"], { attempts: 1, input: JSON.stringify({ title: write.title, body: write.body, labels: write.labels }) })) as { number: number };
        for (const body of write.comments) await gh(["api", "-X", "POST", `repos/${repo}/issues/${number}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body }) });
        log(`Opened #${number} for ${write.test}`);
        break;
      }
      case "reopen":
        await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${write.number}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "open" }) });
        log(`Reopened #${write.number}: ${write.test} was seen again`);
        break;
      case "comment":
        await gh(["api", "-X", "POST", `repos/${repo}/issues/${write.number}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: write.body }) });
        log(`Commented on #${write.number}: ${write.test}`);
        break;
      default: write satisfies never;
    }
  }
}

interface RunInfo {
  readonly id: number;
  readonly name: string;
  readonly event: string;
  readonly head_sha: string;
  readonly run_attempt: number;
  readonly repository: { readonly full_name: string };
  readonly head_repository: { readonly full_name: string } | null;
}

/** What one run of the repository saw: its jobs' records and, from its second attempt on, its jobs that passed rerun. */
export async function runSightings(repo: string, runId: string, attempt: number, now = new Date().toISOString()): Promise<Sighting[]> {
  const run = JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${runId}`])) as RunInfo;
  // a fork's run writes nothing into the ledger: its warnings and logs are text anyone could have written
  if (run.head_repository?.full_name !== repo || run.repository.full_name !== repo) return [];
  const source: Source = run.name === "Soak" ? "soak" : "ci";
  const jobsOf = async (n: number): Promise<Job[]> => (JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${runId}/attempts/${n}/jobs?per_page=100`, "--paginate", "--slurp"])) as { jobs: Job[] }[]).flatMap((page) => page.jobs);
  const current = await jobsOf(attempt);
  const sightings: Sighting[] = [];
  for (const job of current) {
    const annotations = (JSON.parse(await gh(["api", `repos/${repo}/check-runs/${job.id}/annotations?per_page=100`, "--paginate", "--slurp"])) as Annotation[][]).flat();
    const reads = morePastWarnings(annotations) ? [recordsInLog(await gh(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]))] : annotations.map(recordsOf);
    for (const read of reads) sightings.push(...read.records.flatMap((record) => sightingsOf(record, source, now)));
  }
  if (attempt > 1) {
    const url = `https://github.com/${repo}/actions/runs/${runId}/attempts/${attempt - 1}`;
    for (const job of rerunPasses(await jobsOf(attempt - 1), current)) {
      sightings.push(...jobRerunSightings(job, await gh(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]), url, attempt - 1, run.event, run.head_sha, now));
    }
  }
  return sightings;
}

/** pr-merge's flakes.log, a line per job it reran: time, repository, run, attempt, job, file:line or -, head. */
export function logSightings(log: string, repos: readonly string[]): Sighting[] {
  return log.split("\n").flatMap((line) => {
    const [at, repo, run, attempt, job, place, sha] = line.split("\t");
    if (!at || !repo || !run || !job || !repos.includes(repo) || !/^\d+$/.test(run)) return [];
    const file = place && place !== "-" ? place.replace(/:\d+$/, "") : null;
    return [{
      test: file ?? `job: ${job}`, file, suite: "job", retry: "job-rerun" as const, tests: [], run: `https://github.com/${repos[0]}/actions/runs/${run}${attempt ? `/attempts/${attempt}` : ""}`,
      attempt: attempt && /^\d+$/.test(attempt) ? Number(attempt) : null, event: null, sha: sha || null, runner: null, hostType: "unknown",
      throttledPercent: null, memorySomeSeconds: null, memoryFullSeconds: null, infraSuspect: false, source: "pr-merge-log" as const, at,
    }];
  });
}

/** The old tracking issue's comments, one a test the first time the merge queue saw it: back to sightings. */
export function queueIssueSightings(comments: readonly (IssueComment & { readonly created_at: string })[]): Sighting[] {
  const records = comments.filter((comment) => comment.user?.login === BOT).flatMap(({ body, created_at }) => {
    const text = body ?? "";
    const file = /^`([^`]+)` \((unit|integration|browser)\)/.exec(text);
    if (!file) return [];
    const test = /^- Test: `([^`]*)`$/m.exec(text)?.[1] ?? null;
    const run = /^- Run: (\S+)$/m.exec(text)?.[1] ?? null;
    const runner = /^- Runner: `([^`]*)`/m.exec(text)?.[1] ?? null;
    return [{ file: file[1]!, suite: file[2]!, test, run: run === "-" ? null : run, runner, at: created_at }];
  });
  // tests of one file seen in one run are one record, so that a crashed file is one sighting, as sightingsOf makes it
  const grouped = new Map<string, typeof records>();
  for (const entry of records) grouped.set(`${entry.file}\n${entry.run}`, [...(grouped.get(`${entry.file}\n${entry.run}`) ?? []), entry]);
  return [...grouped.values()].flatMap((group) => {
    const first = group[0]!;
    const attempt = /\/attempts\/(\d+)$/.exec(first.run ?? "")?.[1];
    const record: FlakeRecord = {
      suite: first.suite as FlakeRecord["suite"], file: first.file, tests: group.flatMap((entry) => (entry.test === null ? [] : [entry.test])), retry: "passed",
      run: first.run, attempt: attempt ? Number(attempt) : null, event: "merge_group", sha: null, runner: first.runner, job: null, resources: null,
    };
    return sightingsOf(record, "queue-issue", first.at);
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

/** Open ledger issues opened (or last reopened) more than STALE_HOURS before `now` that no open or merged pull request links. */
export function staleItems(issues: readonly { readonly issue: LedgerIssue; readonly openedAt: string; readonly linked: boolean }[], now: number): Stale[] {
  return issues.filter(({ issue, openedAt, linked }) => issue.state === "open" && !linked && now - Date.parse(openedAt) > STALE_HOURS * 3_600_000)
    .map(({ issue, openedAt }) => ({ number: issue.number, test: keyOf(issue.body) ?? issue.title, openedAt, owner: issue.labels.map((label) => label.name).find((name) => name.startsWith("lane:")) ?? "-" }))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

interface TimelineEvent {
  readonly event: string;
  readonly created_at?: string;
  readonly source?: { readonly issue?: { readonly state: string; readonly pull_request?: { readonly merged_at: string | null } } };
}

/** When the issue was last opened, and whether an open or merged pull request refers to it, from its timeline. */
export function openedAndLinked(issue: LedgerIssue, timeline: readonly TimelineEvent[]): { openedAt: string; linked: boolean } {
  const reopened = timeline.filter((event) => event.event === "reopened" && event.created_at).map((event) => event.created_at!).sort().at(-1);
  const linked = timeline.some((event) => event.event === "cross-referenced" && event.source?.issue?.pull_request !== undefined
    && (event.source.issue.state === "open" || Boolean(event.source.issue.pull_request.merged_at)));
  return { openedAt: reopened ?? issue.created_at, linked };
}

export interface SoakDay {
  readonly day: string;
  readonly runs: number;
  readonly failedRuns: number;
  readonly newFlakes: number;
}

/**
 * The soak runs of each day of the last `days` (UTC), and the tests whose earliest sighting in those days was a soak
 * run's that day: one a pull request's run saw before, in the same days, does not count as the soak's.
 */
export function soakDays(runs: readonly { readonly created_at: string; readonly conclusion: string | null }[], sightings: readonly Sighting[], days: number, now: number): SoakDay[] {
  const first = new Map<string, Sighting>();
  for (const sighting of sightings) {
    const seen = first.get(sighting.test);
    if (seen === undefined || sighting.at < seen.at) first.set(sighting.test, sighting);
  }
  return Array.from({ length: days }, (_, back) => new Date(now - (days - 1 - back) * 86_400_000).toISOString().slice(0, 10)).map((day) => ({
    day,
    runs: runs.filter((run) => run.created_at.startsWith(day) && run.conclusion !== null).length,
    failedRuns: runs.filter((run) => run.created_at.startsWith(day) && run.conclusion === "failure").length,
    newFlakes: [...first.values()].filter((sighting) => sighting.source === "soak" && sighting.at.startsWith(day)).length,
  }));
}

const cell = (value: string): string => code(value).replaceAll("|", "\\|");

export function reportBody(stale: readonly Stale[], groups: ReturnType<typeof weekGroups>, repo: string, days: number, until: string, soak: readonly SoakDay[] = []): string {
  const table = (rows: readonly Grouped[], head: string, other: string): string[] => rows.length === 0 ? ["None."] : [
    `| ${head} | Sightings | Infra-suspect | ${other} |`, "|---|---:|---:|---|",
    ...rows.slice(0, 50).map((row) => `| ${cell(row.key)} | ${row.sightings} | ${row.infraSuspect} | ${row.others.slice(0, 8).map(cell).join(", ")}${row.others.length > 8 ? ` and ${row.others.length - 8} more` : ""} |`),
    ...(rows.length > 50 ? ["", `${rows.length - 50} more rows; \`bun scripts/flake-ledger.ts week\` lists them all.`] : []),
  ];
  return [
    "<!-- Written by .github/workflows/ci-flakes.yml (scripts/flake-ledger.ts daily) once a day: edits here are replaced. -->",
    `The flake ledger (issues labelled \`${LEDGER_LABEL}\`) on ${until}.`,
    "",
    `### Open flakes older than ${STALE_HOURS} hours with no linked pull request: ${stale.length}`,
    "",
    ...(stale.length === 0 ? ["None."] : ["| Issue | Test | Owner | Open since |", "|---|---|---|---|", ...stale.map((item) => `| [#${item.number}](https://github.com/${repo}/issues/${item.number}) | ${cell(item.test)} | ${cell(item.owner)} | ${item.openedAt} |`)]),
    "",
    `### The last ${days} days by test`,
    "",
    ...table(groups.byTest, "Test", "Host types"),
    "",
    `### The last ${days} days by host type`,
    "",
    ...table(groups.byHost, "Host type", "Tests"),
    "",
    "### Soak runs of main (.github/workflows/soak.yml)",
    "",
    "| Day (UTC) | Runs | Of them failed | Flaky tests first seen by the soak |",
    "|---|---:|---:|---:|",
    ...soak.map((row) => `| ${row.day} | ${row.runs} | ${row.failedRuns} | ${row.newFlakes} |`),
  ].join("\n");
}

async function loadSightings(repo: string, issues: readonly LedgerIssue[], since: string): Promise<Sighting[]> {
  const all: Sighting[] = [];
  for (const issue of issues) all.push(...sightingsIn(await commentsOf(repo, issue.number, since)));
  return all;
}

const soakRuns = (repo: string, since: string): Promise<{ created_at: string; conclusion: string | null }[]> =>
  gh(["api", `repos/${repo}/actions/workflows/soak.yml/runs?per_page=100&created=>=${since.slice(0, 10)}`, "--paginate", "--jq", ".workflow_runs[] | {created_at, conclusion}"])
    .then((text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { created_at: string; conclusion: string | null }))
    // no soak.yml on the default branch yet: no runs; any other failure stays one
    .catch((error: unknown) => { if (/HTTP 404/.test(String(error))) return []; throw error; });

const defaultRepo = async (): Promise<string> => (await gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).trim();

async function main(): Promise<void> {
  const [command, argument] = process.argv.slice(2);
  const { values } = parseArgs({
    args: process.argv.slice(argument && !argument.startsWith("--") ? 4 : 3),
    options: { repo: { type: "string" }, run: { type: "string" }, attempt: { type: "string", default: "1" }, days: { type: "string", default: "7" }, "dry-run": { type: "boolean", default: false } },
  });
  const repo = values.repo ?? await defaultRepo();
  const dryRun = values["dry-run"];
  const days = Number(values.days);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  switch (command) {
    case "record": {
      if (!values.run || !/^\d+$/.test(values.run) || !/^\d+$/.test(values.attempt)) throw new Error("Usage: bun scripts/flake-ledger.ts record --repo owner/name --run <id> [--attempt <n>] [--dry-run]");
      const sightings = await runSightings(repo, values.run, Number(values.attempt));
      console.log(`Run ${values.run}, attempt ${values.attempt}: ${sightings.length} sightings.`);
      await record(repo, sightings, dryRun);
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
    case "soak": {
      const rows = soakDays(await soakRuns(repo, since), await loadSightings(repo, await ledgerIssues(repo), since), days, Date.now());
      console.log("Day (UTC)   runs  failed  new flakes");
      for (const row of rows) console.log(`${row.day}  ${String(row.runs).padStart(4)}  ${String(row.failedRuns).padStart(6)}  ${String(row.newFlakes).padStart(10)}`);
      return;
    }
    case "daily": {
      const issues = await ledgerIssues(repo);
      const states: { issue: LedgerIssue; openedAt: string; linked: boolean }[] = [];
      for (const issue of issues.filter((candidate) => candidate.state === "open")) {
        states.push({ issue, ...openedAndLinked(issue, await pages<TimelineEvent>(`repos/${repo}/issues/${issue.number}/timeline?per_page=100`)) });
      }
      const sightings = await loadSightings(repo, issues, since);
      const body = reportBody(staleItems(states, Date.now()), weekGroups(sightings, since), repo, days, new Date().toISOString(), soakDays(await soakRuns(repo, since), sightings, days, Date.now()));
      const open = await pages<{ number: number; title: string; user: { login: string } | null; pull_request?: unknown }>(`repos/${repo}/issues?state=open&per_page=100&creator=${encodeURIComponent(BOT)}`);
      const report = open.filter((issue) => issue.pull_request === undefined && issue.title === REPORT_TITLE && issue.user?.login === BOT).map((issue) => issue.number).sort((a, b) => a - b)[0];
      if (dryRun) { console.log(`Would ${report === undefined ? "create" : `replace the body of #${report} with`}:\n${body}`); return; }
      if (report === undefined) await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ title: REPORT_TITLE, body }) });
      else await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${report}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body }) });
      console.log(`Daily report written${report === undefined ? "" : ` to #${report}`}.`);
      return;
    }
    case "import-log": {
      if (!argument) throw new Error("Usage: bun scripts/flake-ledger.ts import-log <flakes.log> --repo owner/name [--dry-run]");
      // the repository was renamed from devswha/ovis: its older lines are this repository's own runs
      await record(repo, logSightings(readFileSync(argument, "utf8"), [repo, "devswha/ovis"]), dryRun);
      return;
    }
    case "import-issue": {
      if (!argument || !/^\d+$/.test(argument)) throw new Error("Usage: bun scripts/flake-ledger.ts import-issue <number> --repo owner/name [--dry-run]");
      await record(repo, queueIssueSightings(await pages(`repos/${repo}/issues/${argument}/comments?per_page=100`)), dryRun);
      return;
    }
    default:
      throw new Error("Usage: bun scripts/flake-ledger.ts record | week | soak | daily | import-log | import-issue (see the comment at the top of scripts/flake-ledger.ts)");
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
