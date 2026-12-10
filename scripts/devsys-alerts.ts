#!/usr/bin/env bun
// The lead's three alerts (scripts/devsys-alerts.json), judged from GitHub reads with GET only.
//
//   bun scripts/devsys-alerts.ts [--state <file>]   one line per alert that fires; exit 0 none, 1 some, 2 a read failed
//
// A runner's offline time is not something GitHub reports, so the first time a runner is seen offline is kept in the
// state file; without --state the runner alert never fires.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type Config = {
  alerts: [
    { id: "main-red-after-rerun"; what: string; attempts: number; fix: string },
    { id: "runner-offline"; what: string; minutes: number; fix: string },
    { id: "queue-wait"; what: string; minutes: number; maxAgeHours: number; fix: string },
  ];
};
export type MainRun = { conclusion: string | null; attempt: number; url: string; sha: string };
export type Runner = { name: string; status: string };
export type QueuedJob = { name: string; url: string; labels: string[]; createdAt: string; runCreatedAt: string };
export type Observation = { main: MainRun | null; runners: Runner[]; queued: QueuedJob[] };
export type State = { offlineSince: Record<string, string> };
export type Firing = { id: string; detail: string; fix: string };

const MINUTE = 60_000;

export function readConfig(path = join(import.meta.dir, "devsys-alerts.json")): Config {
  const config = JSON.parse(readFileSync(path, "utf8")) as Config;
  const ids = config.alerts.map((alert) => alert.id).join();
  if (ids !== "main-red-after-rerun,runner-offline,queue-wait") throw new Error(`devsys-alerts.json lists ${ids}; this script judges main-red-after-rerun, runner-offline and queue-wait, in that order`);
  return config;
}

export function judge(config: Config, seen: Observation, before: State, now: Date): { firing: Firing[]; state: State } {
  const [red, offline, wait] = config.alerts;
  const firing: Firing[] = [];
  if (seen.main && seen.main.conclusion === "failure" && seen.main.attempt >= red.attempts) {
    firing.push({ id: red.id, detail: `${red.what}: attempt ${seen.main.attempt} of ${seen.main.sha.slice(0, 10)} failed (${seen.main.url})`, fix: red.fix });
  }
  const offlineSince: Record<string, string> = {};
  for (const runner of seen.runners) {
    if (runner.status !== "offline") continue;
    const since = before.offlineSince[runner.name] ?? now.toISOString();
    offlineSince[runner.name] = since;
    const minutes = Math.floor((now.getTime() - Date.parse(since)) / MINUTE);
    if (minutes >= offline.minutes) firing.push({ id: offline.id, detail: `${runner.name} offline for ${minutes} minutes or more`, fix: offline.fix });
  }
  const waiting = seen.queued.filter((job) =>
    now.getTime() - Date.parse(job.runCreatedAt) <= wait.maxAgeHours * 60 * MINUTE && now.getTime() - Date.parse(job.createdAt) > wait.minutes * MINUTE);
  for (const kind of ["self-hosted", "hosted"] as const) {
    const jobs = waiting.filter((job) => job.labels.includes("self-hosted") === (kind === "self-hosted"));
    if (!jobs.length) continue;
    const oldest = jobs.reduce((a, b) => (Date.parse(a.createdAt) <= Date.parse(b.createdAt) ? a : b));
    const minutes = Math.floor((now.getTime() - Date.parse(oldest.createdAt)) / MINUTE);
    firing.push({ id: wait.id, detail: `${jobs.length} ${kind} job(s) waiting over ${wait.minutes} minutes; the oldest, ${oldest.name} [${oldest.labels.join(", ")}], for ${minutes} minutes (${oldest.url})`, fix: wait.fix });
  }
  return { firing, state: { offlineSince } };
}

function api<T>(path: string, every = true): T {
  const result = Bun.spawnSync(["gh", "api", ...(every ? ["--paginate", "--slurp"] : []), path], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`gh api ${path}: ${result.stderr.toString().trim()}`);
  return JSON.parse(result.stdout.toString()) as T;
}

function observe(repo: string, maxAgeHours: number, now: Date): Observation {
  type Run = { id: number; conclusion: string | null; run_attempt: number; html_url: string; head_sha: string; created_at: string };
  type Job = { name: string; status: string; html_url: string; labels: string[]; created_at: string };
  const last = api<{ workflow_runs: Run[] }>(`repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=1`, false).workflow_runs[0];
  const runners = api<{ runners: Runner[] }[]>(`repos/${repo}/actions/runners?per_page=100`).flatMap((page) => page.runners).map(({ name, status }) => ({ name, status }));
  const since = new Date(now.getTime() - maxAgeHours * 60 * MINUTE).toISOString();
  const open = ["queued", "in_progress"].flatMap((status) =>
    api<{ workflow_runs: Run[] }[]>(`repos/${repo}/actions/runs?status=${status}&created=>=${since}&per_page=100`).flatMap((page) => page.workflow_runs));
  const queued = open.flatMap((run) => api<{ jobs: Job[] }[]>(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)
    .flatMap((page) => page.jobs).filter((job) => job.status === "queued")
    .map((job) => ({ name: job.name, url: job.html_url, labels: job.labels, createdAt: job.created_at, runCreatedAt: run.created_at })));
  return { main: last ? { conclusion: last.conclusion, attempt: last.run_attempt, url: last.html_url, sha: last.head_sha } : null, runners, queued };
}

function readState(path: string | undefined): State {
  if (!path) return { offlineSince: {} };
  try {
    return JSON.parse(readFileSync(path, "utf8")) as State;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { offlineSince: {} };
    throw error;
  }
}

if (import.meta.main) {
  const at = process.argv.indexOf("--state");
  const statePath = at > 0 ? process.argv[at + 1] : undefined;
  const now = new Date();
  try {
    const config = readConfig();
    const { firing, state } = judge(config, observe(process.env["DEVSYS_ALERTS_REPO"] ?? "ovis-sh/ovis", config.alerts[2].maxAgeHours, now), readState(statePath), now);
    if (statePath) {
      const temp = join(dirname(statePath), `.devsys-alerts-${process.pid}.tmp`);
      writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
      renameSync(temp, statePath);
    }
    for (const alert of firing) console.log(`[${alert.id}] ${alert.detail}. Fix: ${alert.fix}`);
    process.exit(firing.length ? 1 : 0);
  } catch (error) {
    console.error(`devsys-alerts: ${(error as Error).message}`);
    process.exit(2);
  }
}
