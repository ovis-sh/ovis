/**
 * Whether a Claude that moved its conversation to a background job shows that job now (shownJob).
 *
 * `←` moves a conversation to a background job and leaves the pane at Claude's list of agents, from which the same process
 * opens that job, or any other. The PID record goes on naming the job the conversation moved to (`parkedJobId`), whatever
 * the pane shows, and nothing Claude Code writes names the job a terminal is attached to. Two kinds of files tell it
 * together: each attached terminal keeps a journal, with its process, for as long as it shows a job; and each job's worker
 * has `unwatched` in its PID record while no terminal shows it. So the only attached terminal shows the only watched job.
 * Measured on Claude Code 2.1.345 and 2.1.354, where the two follow each other within 13 ms (#6943).
 */

/** The terminals attached to a job now, by their journals. */
export interface AttachedTerminals {
  /** whether the pane's own Claude is one of them */
  readonly own: boolean;
  readonly others: number;
  /** when one last came or left (ms) */
  readonly changed: number;
  /** none came or left since */
  readonly unchanged: () => boolean;
}

/** A live background worker's PID record. */
export interface JobWorker {
  readonly job: string | null;
  readonly sessionId: string;
  readonly waitingFor: string | null;
  readonly unwatched: boolean;
  readonly unchanged: () => boolean;
}

/** Null where a file that could tell otherwise cannot be read. */
export interface AttachFiles {
  readonly terminals: () => Promise<AttachedTerminals | null>;
  /** at least the watched ones and those of the job asked about */
  readonly workers: () => Promise<readonly JobWorker[] | null>;
}

/** How long after a terminal came or left a worker's flag may still be the old one: far past what was measured. */
export const ATTACH_SETTLE_MS = 1000;

/**
 * `job`: the pane shows `job`, whose `worker` this is, for as long as `unchanged`. `another`: it shows a job, and not this
 * one. `unknown`: at the list of agents, or not to be told: another terminal is attached too, one came or left just now, or
 * a Claude Code that keeps no such files.
 */
export type ShownJob =
  | { readonly shows: "job"; readonly worker: JobWorker; readonly unchanged: () => boolean }
  | { readonly shows: "another" | "unknown" };

export async function shownJob(job: string, files: AttachFiles, now: () => number = Date.now): Promise<ShownJob> {
  // the terminals first, and settled: every flag read after them is then right, unless one leaves meanwhile
  const terminals = await files.terminals();
  if (!terminals?.own || now() - terminals.changed < ATTACH_SETTLE_MS) return { shows: "unknown" };
  const workers = await files.workers();
  const mine = workers?.filter((one) => one.job === job) ?? [];
  const worker = mine[0];
  if (workers === null || mine.length !== 1 || worker === undefined || !terminals.unchanged()) return { shows: "unknown" };
  if (worker.unwatched) return { shows: "another" };
  if (terminals.others > 0 || workers.some((one) => one !== worker && !one.unwatched)) return { shows: "unknown" };
  return { shows: "job", worker, unchanged: () => terminals.unchanged() && worker.unchanged() };
}
