#!/usr/bin/env bun
// Whether a push to main changes what the relay Worker would deploy, so relay-deploy.yml asks the production
// environment for approval only when it does.
//
//   bun scripts/relay-deploy-fingerprint.ts               print this checkout's fingerprint
//   bun scripts/relay-deploy-fingerprint.ts --compare     compare it with the commit of the last real deploy (found
//                                                         through the Actions API, GH_TOKEN); with GITHUB_OUTPUT set,
//                                                         write deploy=true|false and reason there
//
// The fingerprint covers what reaches Cloudflare: the Worker minified (no path comments, so moving a file changes
// nothing), wrangler.toml's production settings (comments and the staging section left out) and the wrangler version
// relay-deploy.yml pins. Anything that cannot be compared answers deploy=true: the deploy still waits for its reviewer.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");
export const WORKFLOW = ".github/workflows/relay-deploy.yml";
export const DEPLOY_JOB = "deploy";
export const DEPLOY_STEP = "Deploy the Worker";

export type Fingerprint = { sha256: string; bundle: string; config: string; wrangler: string };
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]));
  return value;
}

export function productionConfig(toml: string): string {
  const { env, ...production } = Bun.TOML.parse(toml) as Record<string, unknown>;
  const others = env && typeof env === "object" ? Object.keys(env).filter((name) => name !== "staging") : [];
  return JSON.stringify(sorted({ ...production, ...(others.length ? { env: Object.fromEntries(others.map((name) => [name, (env as Record<string, unknown>)[name]])) } : {}) }));
}

export function wranglerPin(workflow: string): string {
  const pins = [...workflow.matchAll(/wrangler@(\d+\.\d+\.\d+)/g)].map((match) => match[1]!);
  if (!pins.length || new Set(pins).size !== 1) throw new Error(`${WORKFLOW} should pin one wrangler version (wrangler@X.Y.Z), found ${JSON.stringify(pins)}`);
  return pins[0]!;
}

export async function fingerprint(relay: string, workflow: string): Promise<Fingerprint> {
  const built = await Bun.build({ entrypoints: [join(relay, "worker.ts")], target: "browser", format: "esm", minify: true, external: ["cloudflare:*"] });
  if (!built.success) throw new Error(`the relay Worker did not build: ${built.logs.map(String).join("; ")}`);
  const bundle = sha256((await Promise.all(built.outputs.map((output) => output.text()))).join("\n"));
  const config = sha256(productionConfig(readFileSync(join(relay, "wrangler.toml"), "utf8")));
  const wrangler = wranglerPin(workflow);
  return { sha256: sha256(JSON.stringify({ bundle, config, wrangler })), bundle, config, wrangler };
}

export type DeployRun = { id: number; head_sha: string };
export type DeployJob = { name: string; conclusion: string | null; steps?: { name: string; conclusion: string | null }[] };

// Runs newest first; the first whose deploy job really ran the deploy step (not one that passed without secrets or
// was skipped because nothing changed).
export async function lastDeployedSha(runs: readonly DeployRun[], jobsOf: (run: DeployRun) => Promise<DeployJob[]>): Promise<string | null> {
  for (const run of runs) {
    const jobs = await jobsOf(run);
    const deployed = jobs.some((job) => job.name === DEPLOY_JOB && job.conclusion === "success" && job.steps?.some((step) => step.name === DEPLOY_STEP && step.conclusion === "success"));
    if (deployed) return run.head_sha;
  }
  return null;
}

function gh<T>(path: string): T {
  const result = Bun.spawnSync(["gh", "api", "-X", "GET", path], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`gh api ${path}: ${result.stderr.toString().trim()}`);
  return JSON.parse(result.stdout.toString()) as T;
}

function run(cwd: string, ...command: string[]): void {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")}: ${result.stderr.toString().trim()}`);
}

async function compare(): Promise<{ deploy: boolean; reason: string }> {
  const slug = process.env["GITHUB_REPOSITORY"] ?? "ovis-sh/ovis";
  const { workflow_runs: runs } = gh<{ workflow_runs: DeployRun[] }>(`repos/${slug}/actions/workflows/relay-deploy.yml/runs?branch=main&status=success&per_page=50`);
  const deployed = await lastDeployedSha(runs, async (deployRun) => gh<{ jobs: DeployJob[] }>(`repos/${slug}/actions/runs/${deployRun.id}/jobs?per_page=100`).jobs);
  if (deployed === null) return { deploy: true, reason: "no earlier run of relay-deploy.yml deployed the Worker" };
  const now = await fingerprint(join(repo, "apps/relay"), readFileSync(join(repo, WORKFLOW), "utf8"));
  const old = mkdtempSync(join(process.env["RUNNER_TEMP"] ?? tmpdir(), "relay-deployed-"));
  try {
    run(repo, "git", "worktree", "add", "--detach", old, deployed);
    run(old, "bun", "install", "--frozen-lockfile");
    const then = await fingerprint(join(old, "apps/relay"), readFileSync(join(old, WORKFLOW), "utf8"));
    const parts = (["bundle", "config", "wrangler"] as const).filter((part) => now[part] !== then[part]);
    return parts.length
      ? { deploy: true, reason: `the ${parts.join(", ")} changed since ${deployed.slice(0, 10)}, the last deployed commit` }
      : { deploy: false, reason: `the Worker, its production settings and wrangler are the same as at ${deployed.slice(0, 10)}, the last deployed commit` };
  } finally {
    Bun.spawnSync(["git", "worktree", "remove", "--force", old], { cwd: repo });
    if (existsSync(old)) rmSync(old, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv.includes("--compare")) {
    const verdict = await compare().catch((error: Error) => ({ deploy: true, reason: `could not compare, so deploying: ${error.message}` }));
    console.log(`deploy=${verdict.deploy}: ${verdict.reason}`);
    const output = process.env["GITHUB_OUTPUT"];
    if (output) appendFileSync(output, `deploy=${verdict.deploy}\nreason=${verdict.reason.replace(/\n/g, " ")}\n`);
  } else {
    console.log(JSON.stringify(await fingerprint(join(repo, "apps/relay"), readFileSync(join(repo, WORKFLOW), "utf8")), null, 2));
  }
}
