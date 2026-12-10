import { afterAll, describe, expect, it } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DEPLOY_JOB, DEPLOY_STEP, WORKFLOW, fingerprint, lastDeployedSha, productionConfig, wranglerPin, type DeployJob } from "./relay-deploy-fingerprint.ts";
import { parseWorkflow } from "./shell-workflow-rules.ts";

const repo = join(import.meta.dir, "..");
const workflowText = readFileSync(join(repo, WORKFLOW), "utf8");
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// A copy of apps/relay outside the checkout, at the same depth, so its `../../packages` imports and its packages
// resolve as in the checkout while nothing of the copy shows up in the repository's own file lists.
function relayCopy(): string {
  const root = mkdtempSync(join(tmpdir(), "relay-fingerprint-"));
  made.push(root);
  const relay = join(root, "apps", "relay");
  mkdirSync(join(root, "apps"));
  cpSync(join(repo, "apps/relay"), relay, { recursive: true, filter: (path) => !["node_modules", ".wrangler"].includes(basename(path)) });
  symlinkSync(join(repo, "packages"), join(root, "packages"), "dir");
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  return relay;
}

const edit = (path: string, change: (text: string) => string) => writeFileSync(path, change(readFileSync(path, "utf8")));

describe("the relay deploy fingerprint", () => {
  it("is the same for the checkout and a copy of it, and for a commit that only moves a file", async () => {
    const before = await fingerprint(join(repo, "apps/relay"), workflowText);
    const relay = relayCopy();
    expect(await fingerprint(relay, workflowText)).toEqual(before);
    mkdirSync(join(relay, "net"));
    renameSync(join(relay, "address.ts"), join(relay, "net", "address.ts"));
    edit(join(relay, "net", "address.ts"), (text) => text.replaceAll('from "../../', 'from "../../../').replaceAll('from "./', 'from "../'));
    for (const file of ["worker.ts", "bun.ts", "bun-limits.ts"]) edit(join(relay, file), (text) => text.replaceAll('"./address.ts"', '"./net/address.ts"'));
    expect(readFileSync(join(relay, "worker.ts"), "utf8")).toContain('"./net/address.ts"');
    expect(await fingerprint(relay, workflowText)).toEqual(before);
  });

  it("changes with the Worker's code", async () => {
    const before = await fingerprint(join(repo, "apps/relay"), workflowText);
    const relay = relayCopy();
    edit(join(relay, "worker.ts"), (text) => `${text}\nconsole.log("a changed Worker");\n`);
    const after = await fingerprint(relay, workflowText);
    expect(after.bundle).not.toBe(before.bundle);
    expect(after.sha256).not.toBe(before.sha256);
  });

  it("changes with production settings and the wrangler pin, not with comments or staging", () => {
    const toml = readFileSync(join(repo, "apps/relay/wrangler.toml"), "utf8");
    const base = productionConfig(toml);
    expect(productionConfig(`# a note\n${toml}`)).toBe(base);
    expect(productionConfig(toml.replace('name = "ovis-relay-staging"', 'name = "ovis-relay-staging-2"'))).toBe(base);
    expect(productionConfig(toml.replace("  limit = 600", "  limit = 601"))).not.toBe(base);
    expect(productionConfig(toml.replace('compatibility_date = "2026-10-01"', 'compatibility_date = "2026-10-02"'))).not.toBe(base);
    const pin = wranglerPin(workflowText);
    expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
    expect(wranglerPin(workflowText.replaceAll(`wrangler@${pin}`, "wrangler@9.9.9"))).toBe("9.9.9");
    expect(() => wranglerPin(`${workflowText}\n# bunx wrangler@0.0.1 deploy\n`)).toThrow("one wrangler version");
  });
});

describe("the last deployed commit", () => {
  const job = (name: string, conclusion: string, step: string | null): DeployJob => ({ name, conclusion, steps: step === null ? [] : [{ name: DEPLOY_STEP, conclusion: step }] });

  it("is the newest run whose deploy job ran the deploy step", async () => {
    const jobs: Record<number, DeployJob[]> = {
      1: [job(DEPLOY_JOB, "skipped", null)],
      2: [job(DEPLOY_JOB, "success", "skipped")],
      3: [job("changes", "success", "success")],
      4: [job(DEPLOY_JOB, "success", "success")],
      5: [job(DEPLOY_JOB, "success", "success")],
    };
    const runs = [1, 2, 3, 4, 5].map((id) => ({ id, head_sha: `sha${id}` }));
    expect(await lastDeployedSha(runs, async (run) => jobs[run.id]!)).toBe("sha4");
    expect(await lastDeployedSha(runs.slice(0, 3), async (run) => jobs[run.id]!)).toBeNull();
  });
});

describe("relay-deploy.yml", () => {
  type Job = { name?: string; needs?: string | string[]; if?: string; environment?: unknown; permissions?: Record<string, string>; outputs?: Record<string, string>; steps?: { name?: string; run?: string; env?: Record<string, string> }[] };
  const { jobs } = parseWorkflow(join(repo, WORKFLOW)) as unknown as { jobs: Record<string, Job> };

  it("asks the production environment only from a deploy job gated on the comparison", () => {
    const deploy = jobs[DEPLOY_JOB]!;
    expect(deploy.environment).toMatchObject({ name: "production" });
    expect(deploy.needs).toEqual(["validate", "changes"]);
    expect(deploy.if).toContain("needs.changes.outputs.deploy == 'true'");
    expect(deploy.if).toContain("needs.validate.result == 'success'");
    expect(deploy.steps!.map((step) => step.name)).toContain(DEPLOY_STEP);
    expect(Object.entries(jobs).filter(([, job]) => job.environment !== undefined).map(([id]) => id)).toEqual([DEPLOY_JOB]);
  });

  it("compares with no secret, no environment and read-only permissions", () => {
    const changes = jobs["changes"]!;
    expect(changes.permissions).toEqual({ contents: "read", actions: "read" });
    expect(changes.outputs).toEqual({ deploy: "${{ steps.compare.outputs.deploy }}" });
    expect(JSON.stringify(changes)).not.toContain("secrets.");
    expect(changes.steps!.some((step) => step.run === "bun scripts/relay-deploy-fingerprint.ts --compare")).toBe(true);
  });
});
