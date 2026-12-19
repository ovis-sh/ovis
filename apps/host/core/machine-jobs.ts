import { createHash } from "node:crypto";
import { join } from "node:path";
import type { HcConnection } from "../../../packages/hc/connection.ts";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import type { JobResult, JobStart, JobStatus } from "../../../packages/protocol/machine-jobs.ts";
import { readJsonOrUndefined } from "../platform/fs-json.ts";
import { writePrivateState } from "../platform/private-state.ts";

const LABEL = "ovis.job";
const RETAIN_MS = 24 * 60 * 60_000;
const LIMIT = 128;
const OUTPUT_CHARS = 16_384;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const nameOf = (id: string) => "job-" + id.replaceAll("-", "").slice(0, 26);

interface Entry {
  readonly key: string;
  readonly request: string;
  readonly core: string;
  result: JobResult;
  created?: number;
  identity?: string;
}

export class JobError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}

function statusOf({ output: _output, truncated: _truncated, ...status }: JobResult): JobStatus { return status; }

export interface JobConnection {
  readonly hc: Pick<HcConnection, "call">;
  readonly core: string;
  /** Check the caller and runtime immediately before dispatch, and again before returning output. */
  readonly check: () => void;
}

/**
 * hc owns the program. The host persists a reservation before launch, then the assigned terminal
 * and final output tail. No restart or replay starts a program. A lost launch reply can only be
 * reconciled against the unique job label in this same core.
 */
export class MachineJobs {
  private rows?: Entry[];
  private readonly file: string | undefined;
  private readonly opening = new Set<string>();
  private readonly cancelling = new Set<string>();
  private readers = 0;
  private stopped = false;

  constructor(dir?: string, private readonly now = Date.now) {
    if (dir) this.file = join(dir, "machine-jobs-v1.json");
  }

  stop(): void { this.stopped = true; }

  private records(): Entry[] {
    if (this.stopped) throw new JobError("job_unavailable", "The host is stopping.", 503);
    if (!this.rows) {
      const data = this.file ? readJsonOrUndefined(this.file) : undefined;
      if (data !== undefined && (!Array.isArray(data) || data.length > LIMIT || !data.every(item =>
        typeof item?.key === "string" && typeof item.request === "string" && typeof item.core === "string"
        && typeof item.result?.id === "string" && Number.isSafeInteger(item.result.startedAt)
        && ["starting", "running", "unknown", "finished"].includes(item.result.state)))) {
        throw new JobError("job_unavailable", "The job journal is unreadable.", 503);
      }
      this.rows = data ?? [];
      for (const row of this.rows) {
        // The core may still have an unobserved process after a long outage. Never expire its key
        // on startup and accidentally repeat it solely because its original start was yesterday.
        if (row.result.state !== "finished") row.result = { ...row.result, state: "unknown" };
      }
    }
    const cutoff = this.now() - RETAIN_MS;
    this.rows = this.rows.filter(({ result }) => result.finishedAt === undefined || result.finishedAt > cutoff);
    return this.rows;
  }

  private save(): void {
    if (!this.stopped && this.file) writePrivateState(this.file, this.rows);
  }

  list(): JobStatus[] {
    return this.records().map(row => statusOf(row.result)).reverse();
  }

  private row(id: string): Entry {
    const row = this.records().find(item => item.result.id === id);
    if (!row) throw new JobError("job_missing", "No job with this ID on this PC.", 404);
    return row;
  }

  private matches(row: Entry, term: Terminal): boolean {
    return term.name === nameOf(row.result.id) && term.labels[LABEL] === row.result.id
      && term.address.length > 0 && !term.address.includes("/")
      && (!row.result.terminalId || row.result.terminalId === term.address)
      && (row.created === undefined || term.created_ms === row.created)
      && (row.identity === undefined || term.identity === row.identity);
  }

  private unknown(row: Entry): JobResult {
    if (row.result.state !== "finished" && row.result.state !== "unknown") {
      row.result = { ...row.result, state: "unknown" };
      this.save();
    }
    return row.result;
  }

  async start(connection: JobConnection, input: JobStart): Promise<JobStatus> {
    const { hc, core, check } = connection;
    const rows = this.records();
    const key = hash(input.key);
    const request = hash([input.argv, input.cwd]);
    const prior = rows.find(row => row.key === key);
    if (prior) {
      if (prior.request !== request || prior.core !== core) throw new JobError("job_key_reused", "That key already names a different command or core.");
      return statusOf(prior.result);
    }
    if (rows.length >= LIMIT) throw new JobError("job_limit", "The job journal is full. Check running jobs before starting more.", 429);
    check();
    const id = crypto.randomUUID();
    const row: Entry = { key, request, core, result: { id, state: "starting", startedAt: this.now() } };
    rows.push(row);
    try { this.save(); } catch (error) { rows.pop(); throw error; }
    this.opening.add(id);
    try {
      const term = await hc.call("terminal.run", {
        argv: [...input.argv], cwd: input.cwd, name: nameOf(id), labels: { [LABEL]: id },
        keep: false, rm: false, wait: false, no_parent: true, no_notify: true,
      }, undefined, undefined, check);
      check();
      if (!term || !this.matches(row, term)) return this.unknown(row);
      this.remember(row, term);
      return row.result;
    } catch {
      return this.unknown(row);
    } finally { this.opening.delete(id); }
  }

  private remember(row: Entry, term: Terminal): void {
    if (row.result.state === "finished") return;
    if (row.result.state === "running" && row.result.terminalId === term.address) return;
    row.created = term.created_ms;
    if (term.identity) row.identity = term.identity;
    row.result = { ...row.result, state: "running", terminalId: term.address };
    this.save();
  }

  private async sample(connection: JobConnection, row: Entry, output: boolean, cancel: boolean, resample = true): Promise<JobResult> {
    const { hc, core, check } = connection;
    const { id } = row.result;
    check();
    if (row.core !== core) return { id, startedAt: row.result.startedAt, state: "unknown" };
    if (row.result.state === "finished" || this.opening.has(id)) return row.result;
    const get = () => hc.call("terminal.get", { terminal: row.result.terminalId ?? nameOf(id) }, undefined, undefined, check);
    const before = await get().catch(() => null);
    if (!before || !this.matches(row, before)) return this.unknown(row);
    this.remember(row, before);
    let term = before;
    if (cancel && before.state === "live") {
      // Use only the name generated for this run. A recycled numeric address can name a person's new tab.
      await hc.call("terminal.kill", { terminal: nameOf(id) }, undefined, undefined, check);
      term = await get();
      if (!this.matches(row, term)) return this.unknown(row);
    }
    if (term.state === "live" && !output) return row.result;
    const view = await hc.call("terminal.read", { terminal: term.address, lines: 500 }, undefined, undefined, check).catch(() => null);
    const after = await get().catch(() => null);
    check();
    if (!after || !this.matches(row, after)) return this.unknown(row);
    const tail = view ? { output: view.text.slice(-OUTPUT_CHARS), truncated: !view.complete || view.text.length > OUTPUT_CHARS } : {};
    if (term.state === "live" && after.state === "live") return { ...row.result, ...tail };
    if (term.state === "live") {
      // The program ended during the read. Sample its final screen after the exit.
      return resample ? this.sample(connection, row, true, false, false) : this.unknown(row);
    }
    if (term.finished_ms == null && term.exit_code == null && term.signal == null) return this.unknown(row);
    const finished: JobResult = { ...row.result, ...tail, state: "finished", finishedAt: term.finished_ms ?? this.now(),
      code: term.exit_code ?? null, signal: term.signal ?? null, ...(term.reason && { reason: term.reason }) };
    // Another reader may have reached the end while we awaited the output.
    if (this.row(id).result.state === "finished") return row.result;
    row.result = finished;
    this.save();
    return finished;
  }

  async read(connection: JobConnection, id: string, waitMs: number, cancel: boolean, signal: AbortSignal): Promise<JobResult> {
    const row = this.row(id);
    if (cancel && this.opening.has(id)) throw new JobError("job_starting", "Check the job once its terminal is known.");
    if (cancel && this.cancelling.has(id)) throw new JobError("job_busy", "A cancellation is already in progress.");
    if (this.readers >= 64) throw new JobError("job_busy", "Too many readers.", 429);
    if (cancel) this.cancelling.add(id);
    this.readers++;
    try {
      const deadline = Date.now() + waitMs;
      while (!cancel && !signal.aborted && Date.now() < deadline) {
        const answer = await this.sample(connection, row, false, false);
        if (answer.state === "finished" || answer.state === "unknown" || signal.aborted) return answer;
        await Bun.sleep(Math.max(0, Math.min(750, deadline - Date.now())));
      }
      if (signal.aborted) return row.result;
      return await this.sample(connection, row, true, cancel);
    } finally {
      this.readers--;
      if (cancel) this.cancelling.delete(id);
    }
  }
}
