#!/usr/bin/env bun
// Whether a push to main changes what the relay Worker would deploy, so relay-deploy.yml asks the production
// environment for approval only when it does.
//
//   bun scripts/relay-deploy-fingerprint.ts                      print this checkout's fingerprint (no token needed)
//   bun scripts/relay-deploy-fingerprint.ts --write <file>       write it to <file>
//   bun scripts/relay-deploy-fingerprint.ts --compare <file>     compare <file> with the receipt of the newest deploy
//                                                                attempt (Actions API, GH_TOKEN); with GITHUB_OUTPUT
//                                                                set, write deploy=true|false and reason there
//
// The fingerprint covers the Worker that wrangler.toml's `main` builds to (minified: no path comments, so moving a file
// changes nothing), wrangler.toml's production settings (comments and the staging section left out), bun.lock, the
// build-layout wrapper and the deploy step's command with its wrangler pin. The deploy job writes it as a receipt
// annotation after a successful upload. Only a receipt of the newest deploy attempt counts: an attempt that failed,
// was cancelled or is unread leaves production unknown, and anything unknown answers deploy=true. The deploy still
// waits for its reviewer.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");
export const WORKFLOW = ".github/workflows/relay-deploy.yml";
export const DEPLOY_JOB = "deploy";
export const DEPLOY_STEP = "Deploy the Worker";
export const RECEIPT = "relay-deploy-receipt";
const WRAPPER = "scripts/with-relay-build-layout.ts";

const sha256 = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]));
  return value;
}

export function productionSettings(toml: string): Record<string, unknown> {
  const { env, ...production } = Bun.TOML.parse(toml) as Record<string, unknown>;
  const others = env && typeof env === "object" ? Object.keys(env).filter((name) => name !== "staging") : [];
  return sorted({ ...production, ...(others.length ? { env: Object.fromEntries(others.map((name) => [name, (env as Record<string, unknown>)[name]])) } : {}) }) as Record<string, unknown>;
}

export function deployCommand(workflow: string): string {
  const steps = (Bun.YAML.parse(workflow) as { jobs: Record<string, { steps?: { name?: string; run?: string }[] }> }).jobs[DEPLOY_JOB]?.steps ?? [];
  const run = steps.find((step) => step.name === DEPLOY_STEP)?.run;
  if (!run || !/wrangler@\d+\.\d+\.\d+/.test(run)) throw new Error(`${WORKFLOW}: the ${DEPLOY_JOB} job's "${DEPLOY_STEP}" step should run a pinned wrangler (wrangler@X.Y.Z), found ${JSON.stringify(run)}`);
  return run.trim();
}

export type Inputs = { relay: string; toml: string; lock: string; wrapper: string; workflow: string };

export async function fingerprint(inputs: Inputs): Promise<string> {
  const settings = productionSettings(inputs.toml);
  if ("assets" in settings || "site" in settings) throw new Error("wrangler.toml uploads static files, which this fingerprint does not read");
  if (typeof settings["main"] !== "string") throw new Error("wrangler.toml names no `main` module");
  const built = await Bun.build({ entrypoints: [join(inputs.relay, settings["main"])], target: "browser", format: "esm", minify: true, external: ["cloudflare:*"] });
  if (!built.success) throw new Error(`the relay Worker did not build: ${built.logs.map(String).join("; ")}`);
  const bundle = sha256((await Promise.all(built.outputs.map((output) => output.text()))).join("\n"));
  return sha256(JSON.stringify({ bundle, settings, lock: sha256(inputs.lock), wrapper: sha256(inputs.wrapper), command: deployCommand(inputs.workflow) }));
}

export const checkoutInputs = (root: string = repo): Inputs => ({
  relay: join(root, "apps/relay"),
  toml: readFileSync(join(root, "apps/relay/wrangler.toml"), "utf8"),
  lock: readFileSync(join(root, "bun.lock"), "utf8"),
  wrapper: readFileSync(join(root, WRAPPER), "utf8"),
  workflow: readFileSync(join(root, WORKFLOW), "utf8"),
});

export type DeployStep = { runId: number; attempt: number; jobId: number; startedAt: string | null; conclusion: string | null };
export type Production = { known: true; fingerprint: string; runId: number; attempt: number } | { known: false; reason: string };

// The newest attempt at the deploy step across every run and attempt read decides what production holds: only its
// success with a receipt is known.
export async function production(steps: readonly DeployStep[], receiptOf: (step: DeployStep) => Promise<string | null>): Promise<Production> {
  const started = steps.filter((step) => step.startedAt !== null && step.conclusion !== "skipped");
  if (!started.length) return { known: false, reason: "no deploy attempt was found" };
  const newest = started.reduce((a, b) => (Date.parse(b.startedAt!) > Date.parse(a.startedAt!) ? b : a));
  const where = `run ${newest.runId} attempt ${newest.attempt}`;
  if (newest.conclusion !== "success") return { known: false, reason: `the newest deploy attempt (${where}) ended ${newest.conclusion ?? "unfinished"}, so what production holds is unknown` };
  const receipt = await receiptOf(newest);
  if (receipt === null) return { known: false, reason: `the newest deploy attempt (${where}) left no receipt` };
  return { known: true, fingerprint: receipt, runId: newest.runId, attempt: newest.attempt };
}

export function decide(now: string, deployed: Production): { deploy: boolean; reason: string } {
  if (!deployed.known) return { deploy: true, reason: deployed.reason };
  return now === deployed.fingerprint
    ? { deploy: false, reason: `the Worker, its production settings, the lockfile and the deploy command are the same as run ${deployed.runId} attempt ${deployed.attempt} deployed` }
    : { deploy: true, reason: `something that reaches Cloudflare changed since run ${deployed.runId} attempt ${deployed.attempt} deployed` };
}

export async function decideSafely(work: () => Promise<{ deploy: boolean; reason: string }>): Promise<{ deploy: boolean; reason: string }> {
  try {
    return await work();
  } catch (error) {
    return { deploy: true, reason: `could not compare, so asking for approval: ${(error as Error).message}` };
  }
}

export const RECEIPT_LINE = /^relay-deploy-receipt ([0-9a-f]{64})$/;

function gh<T>(path: string): T {
  const result = Bun.spawnSync(["gh", "api", "-X", "GET", path], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`gh api ${path}: ${result.stderr.toString().trim()}`);
  return JSON.parse(result.stdout.toString()) as T;
}

async function compare(now: string): Promise<{ deploy: boolean; reason: string }> {
  const slug = process.env["GITHUB_REPOSITORY"] ?? "ovis-sh/ovis";
  const current = Number(process.env["GITHUB_RUN_ID"] ?? 0);
  type Run = { id: number };
  type Job = { id: number; name: string; run_attempt: number; steps?: { name: string; conclusion: string | null; started_at: string | null }[] };
  const { workflow_runs: runs } = gh<{ workflow_runs: Run[] }>(`repos/${slug}/actions/workflows/relay-deploy.yml/runs?branch=main&per_page=100`);
  const steps: DeployStep[] = runs.filter((run) => run.id !== current).flatMap((run) =>
    gh<{ jobs: Job[] }>(`repos/${slug}/actions/runs/${run.id}/jobs?filter=all&per_page=100`).jobs
      .filter((job) => job.name === DEPLOY_JOB)
      .flatMap((job) => (job.steps ?? []).filter((step) => step.name === DEPLOY_STEP)
        .map((step) => ({ runId: run.id, attempt: job.run_attempt, jobId: job.id, startedAt: step.started_at, conclusion: step.conclusion }))));
  const deployed = await production(steps, async (step) => {
    const notes = gh<{ message: string }[]>(`repos/${slug}/check-runs/${step.jobId}/annotations?per_page=100`);
    const found = notes.map((note) => RECEIPT_LINE.exec(note.message.trim())?.[1]).filter((hash): hash is string => hash !== undefined);
    return found.length === 1 ? found[0]! : null;
  });
  return decide(now, deployed);
}

if (import.meta.main) {
  const [mode, file] = process.argv.slice(2);
  if (mode === "--compare" && file) {
    const verdict = await decideSafely(async () => {
      const now = readFileSync(file, "utf8").trim();
      if (!/^[0-9a-f]{64}$/.test(now)) throw new Error(`${file} holds no fingerprint`);
      return compare(now);
    });
    console.log(`deploy=${verdict.deploy}: ${verdict.reason}`);
    const output = process.env["GITHUB_OUTPUT"];
    if (output) appendFileSync(output, `deploy=${verdict.deploy}\nreason=${verdict.reason.replace(/\n/g, " ")}\n`);
  } else if (mode === "--write" && file) {
    writeFileSync(file, `${await fingerprint(checkoutInputs())}\n`);
  } else if (mode === undefined) {
    console.log(await fingerprint(checkoutInputs()));
  } else {
    console.error("Usage: bun scripts/relay-deploy-fingerprint.ts [--write <file> | --compare <file>]");
    process.exit(2);
  }
}
