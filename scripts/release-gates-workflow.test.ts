import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWorkflow, root, topLevelTerms, type Job, type Workflow } from "./shell-workflow-rules.ts";

/**
 * A workflow that publishes a build of a commit the release check never saw (release.yml's `--release`) runs the strict
 * gate check on that exact commit first, pending gates included: `bun scripts/release-guards.ts --gates-at "$SHA"` in a
 * read-only job that each of its privileged jobs waits for. Main's tree check lets a pending gate's first half stand
 * alone, so without it a nightly, a site or a bundle could ship that half without its rest.
 */
const dir = join(root, ".github/workflows");
const GATE_RUN = 'bun scripts/release-guards.ts --gates-at "$SHA"';
const checkoutRef = (job: Job): string | undefined => job.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.["ref"];

/**
 * Each gated workflow: the read-only job that runs the check, the commit the workflow publishes, and the artifact kinds
 * it ships (scripts/release-gates.ts), so a gate on one kind holds only the workflows that ship it.
 */
const GATED: Record<string, { job: string; published: (workflow: Workflow) => string | undefined; kinds: string }> = {
  // every publishing job of the beta builds needs.pick.outputs.sha: the beta tag installs take the host from, the PTY
  // host and launcher, the desktop beta (which bundles the server) and the Android nightly
  "beta.yml": { job: "pick", published: (workflow) => workflow.jobs["pick"]!.outputs?.["sha"], kinds: "host,desktop,mobile" },
  // the site and its demo, built from apps/web like the hosted client
  "pages.yml": { job: "build", published: (workflow) => checkoutRef(workflow.jobs["build"]!), kinds: "site" },
  "shell-preview.yml": { job: "shell-build", published: (workflow) => checkoutRef(workflow.jobs["shell-build"]!), kinds: "site" },
  // the tag's commit, which every bundle job checks out; ssh, not a job of its own, so no Bun pin is added (bunPins).
  // A remote bundle carries the host server (BUNDLE_PATHSPECS) besides the bridge.
  "remote-bundles.yml": { job: "ssh", published: () => "${{ github.sha }}", kinds: "host,bridge" },
  "relay-deploy.yml": { job: "gates", published: (workflow) => checkoutRef(workflow.jobs["deploy"]!), kinds: "relay" },
};
/** Publishing workflows that only publish what passed the release check, and why. */
const COVERED: Record<string, string> = {
  "release.yml": "its preflight runs --release, the strict check, on the commit it tags",
  "desktop.yml": "attaches only to a published vX.Y.Z release, built from that tag",
  "desktop-rollout.yml": "changes the feed share of a published release, building nothing",
  "pty-sidecar-attach.yml": "attaches only to a published vX.Y.Z release, built from that tag",
};
// a release or Pages write token, or a deploy by command (a Cloudflare token comes from a secret, not a permission)
const DEPLOYS = /gh release (?:create|upload|edit)\b|\bwrangler\S* (?:pages )?deploy\b|actions\/deploy-pages@/;
const publishes = (file: string): boolean =>
  DEPLOYS.test(readFileSync(join(dir, file), "utf8")) ||
  Object.values(parseWorkflow(join(dir, file)).jobs).some((job) => job.permissions?.["contents"] === "write" || job.permissions?.["pages"] === "write");

const STATUS = /\b(always|cancelled|failure|success)\s*\(/i;
const needsOf = (job: Job): string[] => [job.needs ?? []].flat();
const readOnly = (workflow: Workflow, job: Job): boolean =>
  job.environment === undefined && !JSON.stringify(job).includes("secrets.") && Object.values(job.permissions ?? workflow.permissions ?? { all: "default" }).every((access) => access === "read" || access === "none");

/**
 * Whether `id` runs only after `gate` passed. Without a status function GitHub's implied success() asks every job it
 * needs to have passed; with one, only the needs its condition requires as a top-level `needs.<id>.result == 'success'`
 * count. Each such need must in turn wait for the gate, which is stricter than GitHub, so a pass here is a pass there.
 */
function waitsFor(workflow: Workflow, id: string, gate: string): boolean {
  const job = workflow.jobs[id]!;
  const condition = job.if ?? "";
  const required = STATUS.test(condition)
    ? topLevelTerms(condition).flatMap((term) => /^needs\.([\w-]+)\.result == 'success'$/.exec(term)?.[1] ?? []).filter((need) => needsOf(job).includes(need))
    : needsOf(job);
  return required.some((need) => need === gate || waitsFor(workflow, need, gate));
}

describe("publishing workflows check the release gates on the commit they publish", () => {
  const files = readdirSync(dir).filter((name) => name.endsWith(".yml")).sort();

  it("every workflow that publishes is gated here or publishes only what passed the release check", () => {
    const publishing = files.filter(publishes);
    expect(publishing).toEqual(Object.keys({ ...GATED, ...COVERED }).sort());
  });

  describe.each(Object.keys(GATED))("%s", (file) => {
    const workflow = parseWorkflow(join(dir, file));
    const { job: gateId, published, kinds } = GATED[file]!;
    const gate = workflow.jobs[gateId]!;

    it("runs --gates-at on the commit it publishes, for the kinds it ships, unconditionally, in a read-only job", () => {
      const steps = (gate.steps ?? []).filter((step) => step.run?.includes("--gates-at"));
      expect(steps.map((step) => [step.run, step.env?.["SHA"], step.if, step["continue-on-error"]])).toEqual([[`${GATE_RUN} --artifact ${kinds}`, published(workflow), undefined, undefined]]);
      expect(published(workflow)).toMatch(/^\$\{\{ .+ \}\}$/);
      expect(gate["continue-on-error"]).toBeUndefined();
      expect(readOnly(workflow, gate)).toBe(true);
    });

    it("holds every privileged job until the check passed", () => {
      const privileged = Object.keys(workflow.jobs).filter((id) => !readOnly(workflow, workflow.jobs[id]!));
      expect(privileged.length).toBeGreaterThan(0);
      expect(privileged.filter((id) => !waitsFor(workflow, id, gateId))).toEqual([]);
    });
  });

  it("finds a privileged job that does not wait for the gate", () => {
    const job = (extra: Partial<Job>): Job => ({ "runs-on": "ubuntu-24.04", ...extra });
    const workflow: Workflow = { on: {}, permissions: { contents: "read" }, jobs: {
      gate: job({}),
      build: job({ needs: "gate" }),
      implied: job({ needs: ["build"], permissions: { contents: "write" } }),
      stated: job({ needs: ["gate", "other"], if: "!cancelled() && needs.gate.result == 'success'" }),
      unstated: job({ needs: ["gate", "other"], if: "!cancelled() && needs.other.result == 'success'" }),
      either: job({ needs: ["gate"], if: "always() && needs.gate.result == 'success' || inputs.force" }),
      other: job({}),
    } };
    expect(["implied", "stated", "unstated", "either", "other"].map((id) => waitsFor(workflow, id, "gate"))).toEqual([true, true, false, false, false]);
    expect(readOnly(workflow, workflow.jobs["implied"]!)).toBe(false);
    expect(readOnly(workflow, job({ environment: "production" }))).toBe(false);
    expect(readOnly(workflow, job({ env: { KEY: "${{ secrets.KEY }}" } }))).toBe(false);
    expect(readOnly(workflow, workflow.jobs["build"]!)).toBe(true);
  });
});
