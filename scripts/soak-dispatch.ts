/**
 * Starts a soak run of main (.github/workflows/soak.yml) while the CI-only VM runners sit idle, and never takes the
 * runners real CI is about to want. A timer on the maintainer's PC runs it every 20 minutes:
 *   bun scripts/soak-dispatch.ts --repo owner/name [--dry-run]
 * It reads the VM heartbeat, the repository variable CI_VM_RUNNERS (`<epoch> <online> <idle> <idle CI-only>`, written
 * by that PC's runner timer every few minutes), and starts a run only when:
 * - the heartbeat is at most HEARTBEAT_MAX_AGE_S old and has its fourth field;
 * - at least MIN_IDLE CI-only runners are idle, of which the run takes half (its `slots`, the most soak jobs at once);
 * - no merge queue run of CI is queued or running (a queue batch is about to want those runners);
 * - no soak run is queued or running.
 * Each decision is one line on stdout, which the timer's journal keeps.
 */
import { parseArgs } from "node:util";
import { gh } from "./ci-flakes.ts";

export const HEARTBEAT_MAX_AGE_S = 600;
export const MIN_IDLE = 4;

export type Decision = { readonly start: true; readonly slots: number; readonly why: string } | { readonly start: false; readonly why: string };

export function decide(heartbeat: string | null, nowMs: number, queueRuns: number, soakRuns: number): Decision {
  const fields = (heartbeat ?? "").trim().split(/\s+/).map(Number);
  if (fields.length < 4 || fields.some((field) => !Number.isInteger(field) || field < 0)) return { start: false, why: `no CI-only count in the heartbeat ${JSON.stringify(heartbeat)}` };
  const [epoch, , , idleCi] = fields as [number, number, number, number];
  const age = Math.round(nowMs / 1000 - epoch);
  if (age > HEARTBEAT_MAX_AGE_S) return { start: false, why: `the heartbeat is ${age}s old` };
  if (idleCi < MIN_IDLE) return { start: false, why: `${idleCi} CI-only runners idle, fewer than ${MIN_IDLE}` };
  if (queueRuns > 0) return { start: false, why: `${queueRuns} merge queue runs of CI queued or running` };
  if (soakRuns > 0) return { start: false, why: `a soak run is already queued or running` };
  return { start: true, slots: Math.floor(idleCi / 2), why: `${idleCi} CI-only runners idle` };
}

const count = async (repo: string, workflow: string, query: string): Promise<number> => {
  let total = 0;
  for (const status of ["queued", "in_progress"]) {
    total += Number(await gh(["api", `repos/${repo}/actions/workflows/${workflow}/runs?status=${status}&per_page=1${query}`, "--jq", ".total_count"]));
  }
  return total;
};

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { repo: { type: "string" }, "dry-run": { type: "boolean", default: false } } });
  const repo = values.repo;
  if (!repo) throw new Error("Usage: bun scripts/soak-dispatch.ts --repo owner/name [--dry-run]");
  let heartbeat: string | null = null;
  try { heartbeat = (await gh(["api", `repos/${repo}/actions/variables/CI_VM_RUNNERS`, "--jq", ".value"])).trim(); } catch {}
  const decision = decide(heartbeat, Date.now(), await count(repo, "ci.yml", "&event=merge_group"), await count(repo, "soak.yml", ""));
  const stamp = new Date().toISOString();
  if (!decision.start) { console.log(`${stamp} soak: skipped, ${decision.why}`); return; }
  if (!values["dry-run"]) await gh(["workflow", "run", "soak.yml", "--repo", repo, "--ref", "main", "-f", `slots=${decision.slots}`], { attempts: 1 });
  console.log(`${stamp} soak: ${values["dry-run"] ? "would start" : "started"} with ${decision.slots} slots, ${decision.why}`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
