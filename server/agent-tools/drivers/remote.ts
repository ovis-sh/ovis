import { FAP_FACE, isRecord } from "../../../shared/harness-tool.ts";
import type { SessionRef, SessionState } from "../../../shared/harness-contract.generated.ts";
import { readCappedJson } from "../../remote-json.ts";
import { isFailure, ovisCode, refuse } from "../fap-errors.ts";
import type { ToolChild } from "../ledger.ts";
import { PANE_RUN } from "../runs.ts";
import type { Interrupted, Launch, Refusal, SessionDriver } from "./driver.ts";

/** the most of one answer from another PC's FAP: a result carries at most 64 KiB of the child's words */
const ANSWER_MAX = 1024 * 1024;
/** a call there may wait 45 s for its child, as one here may */
const CALL_MS = 50_000;

export interface RemoteDriverOptions {
  /** how this PC reaches that PC's own Ovis now (machines.ts endpoint), or undefined while it is not connected */
  readonly reach: (machine: string) => { url: string; token: string } | undefined;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
}

/**
 * A child another PC's own Ovis runs (FAP stage 5): the driver there, on the PC that has the agent's files and hooks,
 * keeps its turns and every rule of its wire; this one carries the FAP calls there for the run that opened it, as the
 * `pc` principal (`caller`), with this PC's access to that one. Its session is `<PC id>/<address there>` here. What
 * that PC answers comes back as native FAP, its receipts included, with its addresses written as this PC's.
 */
export class RemoteDriver implements SessionDriver {
  readonly wire = "terminal" as const;
  /** what that PC answered each open, until the hub takes it: its first send and state are part of it */
  private readonly opened = new Map<string, Record<string, unknown>>();
  constructor(private readonly options: RemoteDriverOptions) {}
  opens(): boolean { return false; }
  takeOpened(session: string): Record<string, unknown> | undefined { const out = this.opened.get(session); this.opened.delete(session); return out; }

  /** One native FAP call on `machine` for `run`; a PC that does not answer, or answers no FAP, is a refusal that says so. */
  async call(machine: string, run: string, verb: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const endpoint = this.options.reach(machine);
    if (!endpoint) return refuse("unavailable", "That PC is not connected now.");
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${endpoint.url}/api/fap`, {
        method: "POST", headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
        body: JSON.stringify({ contract: FAP_FACE, verb, args, caller: { run } }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]) : AbortSignal.timeout(CALL_MS),
      });
    } catch { return refuse("unavailable", "That PC did not answer: it may or may not have acted. Read before trying again."); }
    // an Ovis older than FAP, or one where agent tools do not run, has no such route
    if (response.status === 404) { await response.body?.cancel(); return refuse("unsupported", "That PC's Ovis does not take agent calls: update it, or open the agent there yourself."); }
    let body: unknown;
    try { body = await readCappedJson(response, ANSWER_MAX); } catch { return refuse("unavailable", "That PC's answer could not be read: it may or may not have acted. Read before trying again."); }
    if (!isRecord(body)) return refuse("unavailable", "That PC's answer could not be read.");
    return here(machine, body);
  }

  async open({ run, kind, cwd, args }: Launch): Promise<ToolChild | Refusal> {
    const machine = String(args.on);
    // the card's id is the key there (`args.key`): that PC starts at most once for one card
    const opened = await this.call(machine, run.id, "thread_create", {
      harness: kind, ...(cwd && { cwd }), ...(typeof args.task === "string" && { prompt: args.task }),
      ...(typeof args.wire === "string" && { wire: args.wire }), idempotency_key: String(args.key),
    });
    if (isFailure(opened)) return opened;
    const thread = opened.kind === "ok" && isRecord(opened.thread) ? opened.thread : null;
    const threadOvis = thread && isRecord(thread.ovis) ? thread.ovis : null;
    if (!threadOvis || !isRecord(threadOvis.session)) return refuse("start_failed", "That PC did not start the agent.");
    const ref = threadOvis.session as unknown as SessionRef;
    const prompt = isRecord(opened.prompt) ? opened.prompt : null;
    const promptOvis = prompt && isRecord(prompt.ovis) ? prompt.ovis : null;
    const topOvis = isRecord(opened.ovis) ? opened.ovis : null;
    this.opened.set(ref.address, {
      state: threadOvis.state,
      sent: prompt ? { accepted: true, turn_id: prompt.turn_id, key: promptOvis?.key ?? null, duplicate: promptOvis?.duplicate === true } : null,
      ...(topOvis && isRecord(topOvis.send_error) && { send_error: topOvis.send_error }),
    });
    const there = ref.address.slice(machine.length + 1);
    return { id: ref.uid ?? there, terminal: ref.address, harness: kind, ...(ref.version && { version: ref.version }), parent: run.self, starter: run.id, run: "",
      created: this.options.now(), held: false, turns: [], drive: ref.drive, principal: run.harness === PANE_RUN ? "pane" : "agent", machine, remote: { ...ref, address: there } };
  }
  async ready(row: ToolChild, signal: AbortSignal): Promise<boolean> {
    const read = await this.call(row.machine!, row.starter, "thread_read", { thread: there(row), what: "state" }, signal);
    const ovis = isRecord(read.ovis) ? read.ovis : null;
    return !(ovis && isRecord(ovis.state) && ovis.state.state === "gone") && !(isFailure(read) && ovisCode(read) === "unknown_session");
  }
  ref(row: ToolChild): SessionRef {
    return { ...row.remote!, address: row.terminal, machine: row.machine!, parent: row.parent, started_by: "agent", owner: "agent" };
  }
  async state(row: ToolChild): Promise<SessionState> {
    const read = await this.call(row.machine!, row.starter, "thread_read", { thread: there(row), what: "state" });
    const ovis = isRecord(read.ovis) ? read.ovis : null;
    return ovis && isRecord(ovis.state) ? ovis.state as unknown as SessionState : { state: "gone", turn: null };
  }
  async send(row: ToolChild, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const out = await this.call(row.machine!, row.starter, "thread_send", {
      thread: there(row), message: args.task,
      ...(typeof args.key === "string" && { idempotency_key: args.key }),
      ...(typeof args.delivery === "string" && { delivery: args.delivery }),
    }, signal);
    if (isFailure(out)) return out;
    const ovis = isRecord(out.ovis) ? out.ovis : null;
    return {
      kind: "accepted", session: row.terminal, accepted: true, turn_id: out.turn_id,
      key: ovis?.key ?? null, duplicate: ovis?.duplicate === true,
      ...(typeof out.delivery === "string" && { delivery: out.delivery }),
      ...(ovis && "receipt" in ovis && { receipt: ovis.receipt }),
    };
  }
  async answer(): Promise<object> { return refuse("unsupported", "A child on another PC is answered by a person there."); }
  async read(row: ToolChild, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const out = await this.call(row.machine!, row.starter, "thread_read", {
      thread: there(row), what: args.what,
      ...(args.turn !== undefined && { turn: args.turn }),
      ...(args.cursor !== undefined && { cursor: args.cursor }),
      ...(args.wait_ms !== undefined && { wait_ms: args.wait_ms }),
    }, signal);
    if (isFailure(out)) return out;
    return isRecord(out.ovis) ? out.ovis : refuse("unavailable", "That PC's answer could not be read.");
  }
  wait(row: ToolChild, ms: number, signal: AbortSignal): Promise<Record<string, unknown>> {
    return this.read(row, { what: "state", wait_ms: Math.max(1000, Math.min(45_000, ms)) }, signal);
  }
  result(row: ToolChild, turn: unknown): Promise<Record<string, unknown>> {
    return this.read(row, { what: "result", ...(turn !== undefined && { turn }) });
  }
  async interrupt(row: ToolChild, turn: unknown, signal?: AbortSignal): Promise<(Interrupted & { receipt?: unknown }) | Refusal> {
    const out = await this.call(row.machine!, row.starter, "thread_interrupt", { thread: there(row), ...(turn !== undefined && { turn_id: turn }) }, signal);
    if (isFailure(out)) return out;
    const ovis = isRecord(out.ovis) ? out.ovis : null;
    return {
      outcome: (ovis?.outcome ?? "unknown") as Interrupted["outcome"],
      turn_id: typeof out.turn_id === "string" ? out.turn_id : null,
      ...(ovis && "receipt" in ovis && { receipt: ovis.receipt }),
    };
  }
  async close(row: ToolChild, signal: AbortSignal): Promise<Refusal | null> {
    const out = await this.call(row.machine!, row.starter, "thread_close", { thread: there(row), force: true }, signal);
    // gone there already: nothing is left to close
    return isFailure(out) && ovisCode(out) !== "unknown_session" ? out : null;
  }
}

const there = (row: ToolChild) => row.remote!.address;

/** That PC's native FAP answer with each address it names written as this PC's (`<PC id>/<address>`), its own machine named. */
function here(machine: string, body: Record<string, unknown>): Record<string, unknown> {
  if (body.kind !== "ok") return body;
  const prefix = (addr: unknown) => typeof addr === "string" ? `${machine}/${addr}` : addr;
  const out: Record<string, unknown> = { ...body };
  if (typeof out.address === "string") out.address = prefix(out.address);
  if (typeof out.thread === "string") out.thread = prefix(out.thread);
  if (isRecord(out.thread)) {
    const thread: Record<string, unknown> = { ...out.thread, thread: prefix(out.thread.thread) };
    if (isRecord(thread.ovis)) {
      const ovis: Record<string, unknown> = { ...thread.ovis };
      if (isRecord(ovis.session)) ovis.session = { ...ovis.session, address: prefix(ovis.session.address), machine, parent: null };
      thread.ovis = ovis;
    }
    out.thread = thread;
  }
  if (isRecord(out.prompt)) out.prompt = { ...out.prompt, address: prefix(out.prompt.address), thread: prefix(out.prompt.thread) };
  if (isRecord(out.ovis)) {
    const ovis: Record<string, unknown> = { ...out.ovis };
    if (typeof ovis.session === "string") ovis.session = prefix(ovis.session);
    if (isRecord(ovis.receipt)) ovis.receipt = { ...ovis.receipt, session: prefix(ovis.receipt.session) };
    for (const field of ["final_message", "error"] as const) {
      const words = ovis[field];
      if (isRecord(words) && typeof words.from === "string") ovis[field] = { ...words, from: prefix(words.from) };
    }
    out.ovis = ovis;
  }
  return out;
}
