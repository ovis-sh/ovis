import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./ci-runner-route.sh", import.meta.url));
const repo = "ovis-sh/ovis";
const github = "ubuntu-24.04";
const ours = ["self-hosted", "ovis-linux"];

const created: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ci-runner-route-"));
  created.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

const bin = tempDir();
writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$2" >> "$FAKE_GH/calls"
case "$2" in
  */jobs*) id=\${2#*/runs/}; f=jobs-\${id%%/*} ;;
  *status=in_progress*) f=in_progress ;;
  *status=queued*) f=queued ;;
  *) f=newest ;;
esac
if [ -f "$FAKE_GH/refuse-$f" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
if [ -f "$FAKE_GH/fail-$f" ]; then rm "$FAKE_GH/fail-$f"; echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
cat "$FAKE_GH/$f.json"
`);
chmodSync(join(bin, "gh"), 0o755);

type Job = { name: string; status: string; labels: string[]; created_at: string | null; started_at: string | null };
const ago = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const jobs = (count: number, status: string, labels: string[] = [github], since = 60): Job[] =>
  Array.from({ length: count }, () => ({ name: "Fast checks (1/3)", status, labels, created_at: ago(since), started_at: ago(since) }));
const running = (count: number, labels?: string[], since?: number) => jobs(count, "in_progress", labels, since);
const waiting = (count: number, labels?: string[], since?: number) => jobs(count, "queued", labels, since);
const detecting = (labels = ours, name = "Detect changes"): Job[] => [{ ...running(1, labels)[0]!, name }];

type List = "in_progress" | "queued" | "newest";
function actions(runs: Record<number, Job[]>, lists: List[] = ["in_progress"], updatedAgo = 30): string {
  const dir = tempDir();
  for (const list of ["in_progress", "queued", "newest"] as const) {
    const listed = lists.includes(list) ? Object.keys(runs) : [];
    writeFileSync(join(dir, `${list}.json`), JSON.stringify({ workflow_runs: listed.map((id) => ({ id: Number(id), status: "in_progress", updated_at: ago(updatedAgo) })) }));
  }
  for (const [id, list] of Object.entries(runs)) writeFileSync(join(dir, `jobs-${id}.json`), JSON.stringify({ jobs: list }));
  return dir;
}

const pull = { EVENT_NAME: "pull_request", HEAD_REPO: repo, HOSTED_LIMIT: "48", GITHUB_RUN_ID: "500" };
function route(env: Record<string, string>) {
  const { GITHUB_RUN_ID: _, ...inherited } = process.env;
  const result = spawnSync("bash", [script], { encoding: "utf8", timeout: 20_000, env: { ...inherited, PATH: `${bin}:${process.env["PATH"]}`, REPOSITORY: repo, ...env } });
  expect(result.error).toBeUndefined();
  return result;
}
function linux(env: Record<string, string>): unknown {
  const { status, stdout, stderr } = route(env);
  expect(status, stderr).toBe(0);
  expect(stdout).toMatch(/^linux=.+\n$/);
  return JSON.parse(stdout.slice("linux=".length));
}

describe.skipIf(process.platform === "win32")("CI runner route", () => {
  it("takes GitHub's machines while this run's jobs fit under the limit, and ours over it", () => {
    for (const event of [pull, { ...pull, EVENT_NAME: "merge_group", HEAD_REPO: "" }, { ...pull, EVENT_NAME: "push", HEAD_REPO: "" }]) {
      expect(linux({ ...event, FAKE_GH: actions({}) })).toBe(github);
      expect(linux({ ...event, FAKE_GH: actions({ 1: running(20), 2: waiting(5) }) })).toBe(github);
      expect(linux({ ...event, FAKE_GH: actions({ 1: running(20), 2: waiting(6) }) })).toEqual(ours);
    }
  });

  it("counts GitHub's Windows and macOS machines, and no job that holds none of them", () => {
    const held = [...running(21), ...running(2, ["windows-latest"]), ...waiting(3, ["macos-15"])];
    const free = [...running(12, ours), ...waiting(3, ours), ...running(4, [github], 4000), ...waiting(4, [github], 90_000), ...jobs(4, "completed"), ...jobs(4, "waiting"), ...running(4, [])];
    expect(linux({ ...pull, FAKE_GH: actions({ 1: [...held, ...free] }) })).toEqual(ours);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: [...held.slice(1), ...free] }) })).toBe(github);
    // a run nothing has updated for a day is a stale record, and this run's own Detect changes ends before its jobs start
    expect(linux({ ...pull, FAKE_GH: actions({ 1: held }, ["in_progress"], 90_000) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: held.slice(1), 500: detecting([github]) }) })).toBe(github);
  });

  it("counts the jobs an older run is about to queue, so runs that start together do not all fit", () => {
    expect(linux({ ...pull, FAKE_GH: actions({ 499: detecting(), 500: detecting() }) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 498: detecting(), 499: detecting(ours, "validate / Detect changes"), 500: detecting() }) })).toEqual(ours);
    // a newer run counts this one, not the other way round
    expect(linux({ ...pull, FAKE_GH: actions({ 500: detecting(), 501: detecting(), 502: detecting(), 503: detecting() }) })).toBe(github);
  });

  it("stays at GitHub over the limit once eight jobs wait for our runners too", () => {
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(50), 2: waiting(8, ["ovis-linux", "self-hosted"]) }) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(50), 2: [...waiting(7, ours), ...waiting(9, ["self-hosted", "self-hosted-ovis-light"])] }) })).toEqual(ours);
  });

  it("reads a run once however many of GitHub's lists name it, and one that only the newest runs show", () => {
    const FAKE_GH = actions({ 1: running(25) }, ["in_progress", "queued", "newest"]);
    expect(linux({ ...pull, FAKE_GH })).toBe(github);
    expect(readFileSync(join(FAKE_GH, "calls"), "utf8").split("\n").filter((call) => call.includes("/jobs"))).toHaveLength(1);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(26) }, ["newest"]) })).toEqual(ours);
  });

  it("obeys CI_HOSTED_LIMIT: 0 is always ours and 999 always GitHub, and refuses anything but a number", () => {
    const full = actions({ 1: running(60), 2: waiting(20, ours) });
    expect(linux({ ...pull, HOSTED_LIMIT: "0", FAKE_GH: full })).toEqual(ours);
    expect(linux({ ...pull, HOSTED_LIMIT: "0", FAKE_GH: tempDir() })).toEqual(ours);
    expect(linux({ ...pull, HOSTED_LIMIT: "999", FAKE_GH: actions({ 1: running(60) }) })).toBe(github);
    for (const HOSTED_LIMIT of ["", "-1", "4 8", "1000", "ten"]) {
      const result = route({ ...pull, HOSTED_LIMIT, FAKE_GH: full });
      expect([result.status, result.stdout]).toEqual([1, ""]);
      expect(result.stderr).toContain("::error::CI_HOSTED_LIMIT must be a number");
    }
  });

  it("never sends a fork's pull request or a hosted_only run to our runners", () => {
    const busy = actions({ 1: running(60) });
    for (const HOSTED_LIMIT of ["0", "48", ""]) {
      for (const EVENT_NAME of ["pull_request", "pull_request_target"]) {
        for (const HEAD_REPO of ["someone/ovis", ""]) expect(linux({ ...pull, EVENT_NAME, HEAD_REPO, HOSTED_LIMIT, FAKE_GH: busy })).toBe(github);
      }
      expect(linux({ ...pull, HOSTED_ONLY: "true", HOSTED_LIMIT, FAKE_GH: busy })).toBe(github);
    }
  });

  it("asks again after a server error, and goes to GitHub when the jobs cannot be read", () => {
    for (const f of ["in_progress", "newest", "jobs-1"]) {
      const again = actions({ 1: running(60) });
      writeFileSync(join(again, `fail-${f}`), "");
      expect([f, linux({ ...pull, FAKE_GH: again })]).toEqual([f, ours]);
      const refused = actions({ 1: running(60), 2: running(1) });
      writeFileSync(join(refused, `refuse-${f}`), "");
      const result = route({ ...pull, FAKE_GH: refused });
      expect([f, result.status, result.stdout]).toEqual([f, 0, `linux="${github}"\n`]);
      expect(result.stderr).toContain("::warning::could not read the runs' jobs");
    }
  });

  it("counts a run as ci.yml's jobs after Detect changes, without the two that end it", () => {
    type CiJob = { strategy?: { matrix?: { shard?: unknown[] } } };
    const ci = Bun.YAML.parse(readFileSync(fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)), "utf8")) as { jobs: Record<string, CiJob> };
    const count = Object.entries(ci.jobs).filter(([id]) => !["changes", "integration-browser", "verdict"].includes(id))
      .reduce((sum, [, job]) => sum + (job.strategy?.matrix?.shard?.length ?? 1), 0);
    expect(readFileSync(script, "utf8")).toContain(`\nrun_jobs=${count}\n`);
  });
});
