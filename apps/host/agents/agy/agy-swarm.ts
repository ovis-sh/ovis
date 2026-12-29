import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { readAgyTask, type AgyTaskState } from "./agy-task-ledger.ts";

/**
 * Whether a swarm's workers work or rest. Agy's coordinator only records that it added or killed one; in between a worker
 * takes a piece of work, reports on the board and rests (`swarm_wait`) until a post wakes it, and a monitor may rest there
 * long after all is done. As Agy's own board does, each worker's transcript is asked: it rests once its turn ended with a reply
 * or with a `swarm_wait` that was taken, unless a command of its own or one of its own workers still runs.
 */
export interface AgyWorkerView {
  ino: number; offset: number; decoder: StringDecoder; partial: string;
  tasks: AgyTaskState;
  /** its turn has ended */
  idle: boolean;
  /** the step `swarm_wait` answers in, and those of the commands nobody waits for, in the newest batch of calls */
  wait: number | null; daemons: Set<number>;
  /** when it last did something; null while nothing is known */
  at: number | null;
}

/** So much of the end of a transcript is read at first; what it got since, after that. */
const TAIL = 1024 * 1024;
/** So deep the workers of workers are asked after. */
const DEEP = 3;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

const fresh = (ino: number, offset: number): AgyWorkerView => ({ ino, offset, decoder: new StringDecoder("utf8"), partial: "",
  tasks: { tasks: new Map() }, idle: false, wait: null, daemons: new Set(), at: null });

function take(view: AgyWorkerView, line: string): void {
  let entry: Record<string, unknown>;
  try { entry = Object(JSON.parse(line)) as Record<string, unknown>; } catch { return; }
  const at = Date.parse(String(entry.created_at)), step = Number(entry.step_index);
  if (!Number.isFinite(at)) return;
  switch (entry.type) {
    case "PLANNER_RESPONSE": {
      const calls = (Array.isArray(entry.tool_calls) ? entry.tool_calls : []) as ({ name?: unknown; args?: { IsDaemon?: unknown } } | null)[];
      const wait = calls.findIndex((call) => call?.name === "swarm_wait");
      view.wait = wait < 0 ? null : step + 1 + wait;
      view.daemons = new Set(calls.flatMap((call, index) => call?.args?.IsDaemon === true ? [step + 1 + index] : []));
      view.idle = calls.length === 0 || entry.status === "CANCELED" || entry.status === "ERROR";
      view.at = at;
      break;
    }
    case "GENERIC":
      if (step === view.wait && entry.status === "DONE") view.idle = true;
      if (view.daemons.has(step)) return;
      break;
    case "ERROR_MESSAGE": view.idle = true; view.at = at; break;
    case "USER_INPUT": view.idle = false; view.at = at; break;
    case "SYSTEM_MESSAGE":
      // a card for the screen alone has no words, and wakes nobody
      if (typeof entry.content === "string" && entry.content) { view.idle = false; view.at = at; }
      break;
    default: return;
  }
  readAgyTask(view.tasks, entry);
}

function follow(known: AgyWorkerView | undefined, path: string): AgyWorkerView | undefined {
  let fd: number;
  try { fd = openSync(path, READ_FLAGS); } catch { return known; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return known;
    const { ino, size } = stat;
    let view = known, cut = false;
    if (!view || view.ino !== ino || size < view.offset) {
      const from = Math.max(0, size - TAIL);
      view = fresh(ino, from);
      cut = from > 0;
    }
    const buffer = Buffer.alloc(Math.min(TAIL, size - view.offset));
    while (view.offset < size) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - view.offset), view.offset);
      if (read <= 0) break;
      view.offset += read;
      const lines = (view.partial + view.decoder.write(buffer.subarray(0, read))).split("\n");
      view.partial = lines.pop()!;
      // the first piece may begin in the midst of a line
      if (cut && lines.length > 0) { lines.shift(); cut = false; }
      for (const line of lines) take(view, line);
    }
    return view;
  } catch { return known; } finally { closeSync(fd); }
}

const works = ({ idle, tasks }: AgyWorkerView): boolean =>
  !idle || [...tasks.agyHistory?.values() ?? []].some((rec) => rec.status === "running" && rec.category !== "timer");

/** Brings each worker that was not killed to how its own transcript, beside the coordinator's at `path`, says it stands. */
export function followAgyWorkers(state: AgyTaskState, path: string, deep = 0): void {
  for (const rec of state.agyHistory?.values() ?? []) {
    if (rec.worker === undefined) continue;
    const own = join(path, "../../../..", rec.id, ".system_generated", "logs", "transcript_full.jsonl");
    const views = state.agyWorkers ??= new Map<string, AgyWorkerView>(), view = follow(views.get(rec.id), own);
    if (!view) continue;
    views.set(rec.id, view);
    if (deep + 1 < DEEP) followAgyWorkers(view.tasks, own, deep + 1);
    if (view.at === null) continue;
    if (!works(view)) {
      if (rec.status === "running" && view.at >= rec.startedAt) { rec.status = "completed"; rec.endedAt = view.at; state.tasks.delete(rec.id); }
      continue;
    }
    if (rec.status !== "running") {
      // what it did before its end is none of what it does now
      if (view.at <= (rec.endedAt ?? 0)) continue;
      Object.assign(rec, { status: "running", startedAt: view.at, endedAt: null });
    }
    rec.lives = view.at;
    state.tasks.set(rec.id, { at: rec.startedAt, due: null, lives: view.at });
  }
}
