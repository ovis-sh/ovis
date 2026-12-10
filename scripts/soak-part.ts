/**
 * One part of a soak run of main (.github/workflows/soak.yml), each run as CI runs it, under `bun run check` (OVIS_SOAK=1
 * makes every failure a record, scripts/queue-flakes.ts):
 *   bun scripts/soak-part.ts unit | "integration <k>/3" | "browser ui" | "browser <k>/5" | "tui seeds" | "zoom card"
 * The browser parts split the scripts as ci.yml does, its UI suites read from ci.yml itself. Two parts are the soak's own:
 * - "tui seeds" runs the TUI's property tests with SEEDS fresh seeds each (TUI_SEEDED lists each file with the
 *   variable its seed is read from); a failing seed is recorded with the seed in the test's name, so that it can be run
 *   again exactly;
 * - "zoom card" runs scripts/composer-draft-demo-regression.ts, whose CSS zoom loop can park Chromium's renderer
 *   (about once in 600 to 1,600 runs on a VM), ZOOM_ROUNDS times in four copies at once, the load it was seen under.
 */
import { join } from "node:path";
import { failedTests, flakeRecord, reportFlakes, type FlakeRecord } from "./queue-flakes.ts";

export const TUI_SEEDED: readonly { readonly file: string; readonly variable: string }[] = [
  { file: "apps/tui/model/keymap.property.test.ts", variable: "MODEL_SEED" },
  { file: "apps/tui/model/ladder.property.test.ts", variable: "MODEL_SEED" },
  { file: "apps/tui/core/pane.model.test.ts", variable: "OVIS_TUI_MODEL_SEED" },
  { file: "apps/tui/view/paint.test.ts", variable: "PAINT_SEED" },
];
export const ZOOM_SCRIPT = "scripts/composer-draft-demo-regression.ts";
const ZOOM_COPIES = 4;
const repo = join(import.meta.dir, "..");

interface Step {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** ci.yml's browser-main job's list of UI suites, which the other browser parts leave out. */
export function uiSuites(ciYaml: string): string {
  const ci = Bun.YAML.parse(ciYaml) as { jobs: Record<string, { steps: { name?: string; env?: Record<string, string> }[] }> };
  const list = ci.jobs["browser-main"]?.steps.find((step) => step.env?.["BROWSER_SCRIPTS"])?.env?.["BROWSER_SCRIPTS"];
  if (!list) throw new Error("ci.yml's browser-main job names no BROWSER_SCRIPTS");
  return list;
}

export function stepOf(part: string, ui: string): Step {
  const check = (...command: string[]): string[] => ["bun", "run", "check", ...command];
  const browser = ["run", "--build", "--", "bun", "scripts/ci-browser-parallel.ts"];
  if (part === "unit") return { command: check("run", "--", "bun", "scripts/ci-tests.ts", "unit"), env: {} };
  let match = /^integration ([1-3])\/3$/.exec(part);
  if (match) return { command: check("integration"), env: { INTEGRATION_SHARD: `${match[1]}/3`, HERDR_TEST_SHARDS: "4" } };
  if (part === "browser ui") return { command: check(...browser), env: { BROWSER_SCRIPTS: ui, BROWSER_WORKERS: "2" } };
  match = /^browser ([1-5])\/5$/.exec(part);
  if (match) return { command: check(...browser), env: { BROWSER_BUILD_SHELL: "1", BROWSER_EXCLUDE: ui, BROWSER_SHARD: `${match[1]}/5`, BROWSER_WORKERS: "3" } };
  if (part === "tui seeds") return { command: check("run", "--", "bun", "scripts/soak-part.ts", "--seeds"), env: {} };
  if (part === "zoom card") return { command: check("run", "--build", "--", "bun", "scripts/soak-part.ts", "--zoom"), env: {} };
  throw new Error(`No soak part "${part}"`);
}

const count = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

async function run(command: readonly string[], env: Record<string, string | undefined>, quiet = false): Promise<{ code: number; output: string }> {
  const child = Bun.spawn([...command], { cwd: repo, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (!quiet) process.stdout.write(out + err);
  return { code, output: out + err };
}

/** Each seeded file under `seeds` fresh seeds; a failure is a record of the tests that failed, each named with its seed. */
async function seeds(): Promise<number> {
  const total = count(process.env["SEEDS"], 20);
  const records: FlakeRecord[] = [];
  for (const { file, variable } of TUI_SEEDED) {
    for (let index = 0; index < total; index++) {
      const seed = String(1 + Math.floor(Math.random() * 2 ** 31));
      const { code, output } = await run([process.execPath, "test", "--timeout", "60000", `./${file}`], { ...process.env, [variable]: seed }, true);
      console.log(`${file} ${variable}=${seed}: ${code === 0 ? "passed" : "FAILED"}`);
      if (code === 0) continue;
      process.stdout.write(output);
      const tests = failedTests(output);
      records.push(flakeRecord("unit", file, (tests.length > 0 ? tests : ["the file"]).map((test) => `${test} [${variable}=${seed}]`), process.env, null, "failed"));
    }
  }
  reportFlakes("unit", records);
  return records.length > 0 ? 1 : 0;
}

/** ZOOM_ROUNDS rounds of the zoom card in ZOOM_COPIES lanes at once, each lane with its own check folder. */
async function zoom(): Promise<number> {
  const rounds = count(process.env["ZOOM_ROUNDS"], 10);
  const base = process.env["CHECK_DIR"] || join(repo, ".ci");
  const lane = async (copy: number): Promise<number> => {
    let failed = 0;
    for (let round = 1; round <= rounds; round++) {
      const { code } = await run(["bun", "scripts/ci-browser-parallel.ts"], { ...process.env, CHECK_DIR: join(base, `zoom-${copy}`), BROWSER_SCRIPTS: ZOOM_SCRIPT, BROWSER_WORKERS: "1" });
      console.log(`zoom card, copy ${copy}, round ${round}: ${code === 0 ? "passed" : "FAILED"}`);
      if (code !== 0) failed++;
    }
    return failed;
  };
  const failed = (await Promise.all(Array.from({ length: ZOOM_COPIES }, (_, copy) => lane(copy + 1)))).reduce((sum, value) => sum + value, 0);
  console.log(`zoom card: ${failed} of ${rounds * ZOOM_COPIES} runs failed`);
  return failed > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const part = process.argv[2];
  if (part === "--seeds") return seeds();
  if (part === "--zoom") return zoom();
  if (!part) throw new Error("Usage: bun scripts/soak-part.ts <part>");
  const step = stepOf(part, uiSuites(await Bun.file(join(repo, ".github/workflows/ci.yml")).text()));
  return (await run(step.command, { ...process.env, ...step.env })).code;
}

if (import.meta.main) {
  main().then((code) => { process.exitCode = code; }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
