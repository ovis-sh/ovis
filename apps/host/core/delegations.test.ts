import { describe, expect, it } from "bun:test";
import type { DelegationsFrame } from "../../../packages/protocol/delegation.ts";
import type { TaskReceipt } from "../../../packages/protocol/session-turn.ts";
import {
  DELEGATION_IDLE_MS, DELEGATION_KEEP_MS, DELEGATION_LIMIT, DELEGATION_WAITERS, DelegationBook, DelegationRefused,
  type DelegationPin, type DelegationPorts, type SendResult,
} from "./delegations.ts";

interface FakeSend {
  readonly order: { id: string; paneId: string; text: string; binding: string };
  aborted: boolean;
  end(result: SendResult): void;
}

function harness() {
  const calls: string[] = [];
  const frames: DelegationsFrame[] = [];
  const sends: FakeSend[] = [];
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const env = { now: 1_000, runtime: 1, occupant: true, waiting: new Set<string>(), typed: new Map<string, number>() };
  const hooks: { beforeWrite?: () => void; afterWrite?: () => void } = {};
  let ids = 0;
  const ports: DelegationPorts = {
    waiting: (pane) => env.waiting.has(pane),
    typed: (pane) => env.typed.get(pane) ?? 0,
    send: (order) => {
      calls.push(`send ${order.paneId} ${order.binding}`);
      const done = Promise.withResolvers<SendResult>();
      const send: FakeSend = { order, aborted: false, end: done.resolve };
      sends.push(send);
      return { abort: () => { send.aborted = true; }, done: done.promise };
    },
    interrupt: async (pane, { confirm, still }) => {
      if (!await confirm()) return false;
      hooks.beforeWrite?.();
      if (!still()) return false;
      calls.push(`interrupt ${pane}`);
      hooks.afterWrite?.();
      return true;
    },
    occupant: async () => env.occupant,
    lifetime: () => { const at = env.runtime; return () => env.runtime === at; },
    publish: (frame) => { frames.push(frame); },
    now: () => env.now,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    schedule: (at, run) => { const timer = { at, run, live: true }; timers.push(timer); return () => { timer.live = false; }; },
  };
  const book = new DelegationBook(ports);
  const pin = (to: string, agent = "codex"): DelegationPin => ({ binding: `binding-${to}`, terminal: `term-${to}`, agent, pid: 42 });
  const make = (from: string, to: string, key: string, agent = to.startsWith("claude") ? "claude" : "codex", status = "idle") =>
    book.delegate(from, to, `task ${key}`, key, ["to", to, `task ${key}`], { from: "claude", to: agent, status }, pin(to, agent));
  const receipt = (id: string, pane: string, state: TaskReceipt["state"], extra: Partial<TaskReceipt> = {}) =>
    book.receipt({ type: "task-receipt", pane_id: pane, request_id: id, state, ...extra });
  const status = (pane: string, agent_status: "working" | "blocked" | "idle" | "done") => book.observe({ type: "pane-status", pane_id: pane, agent_status });
  /** the send of task `id` reached its target as a typed message (Claude) or a turn the agent names (Codex) */
  const deliver = async (id: string, pane: string, turn?: string) => {
    receipt(id, pane, "accepted", { accepted_at: 1 });
    if (turn) receipt(id, pane, "started", { turn_id: turn });
    else receipt(id, pane, "outcome_unknown");
    sends.find((send) => send.order.id === id)!.end({ sent: true });
    await Promise.resolve(); await Promise.resolve();
  };
  const advance = (ms: number) => {
    env.now += ms;
    for (const timer of [...timers]) if (timer.live && timer.at <= env.now) { timer.live = false; timer.run(); }
  };
  const interrupts = () => calls.filter((call) => call.startsWith("interrupt"));
  return { book, calls, frames, sends, env, hooks, make, receipt, status, deliver, advance, interrupts };
}

const refusal = (run: () => unknown): string | undefined => {
  try { run(); } catch (error) { if (error instanceof DelegationRefused) return error.code; throw error; }
  return undefined;
};
const refusedAsync = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try { await run(); } catch (error) { if (error instanceof DelegationRefused) return error.code; throw error; }
  return undefined;
};

describe("delegation book", () => {
  it("refuses a task back to its delegator, directly or through another pane, and to the pane itself", () => {
    const { make } = harness();
    make("claude-a", "codex-b", "k1");
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBe("loop");
    make("codex-b", "codex-c", "k3");
    expect(refusal(() => make("codex-c", "claude-a", "k4"))).toBe("loop");
    expect(refusal(() => make("claude-a", "claude-a", "k5"))).toBe("self");
    // a pane two tasks reach is no loop
    expect(refusal(() => make("claude-a", "codex-c", "k6"))).toBeUndefined();
  });

  it("sends a task once, to the pinned conversation, and answers its key again with that task, never sending or retargeting", () => {
    const { book, make, calls } = harness();
    const first = make("claude-a", "codex-b", "k1");
    const again = make("claude-a", "codex-b", "k1");
    expect(again.replayed).toBe(true);
    expect(again.delegation.id).toBe(first.delegation.id);
    expect(calls).toEqual(["send codex-b binding-codex-b"]);
    // the same key for another task, or another target, is refused before anything is sent
    expect(refusal(() => book.delegate("claude-a", "codex-b", "other", "k1", ["to", "codex-b", "other"], { from: null, to: "codex" }, { binding: "x", terminal: "t", agent: "codex", pid: null }))).toBe("key_reused");
    expect(refusal(() => book.delegate("claude-a", "codex-c", "task k1", "k1", ["to", "codex-c", "task k1"], { from: null, to: "codex" }, { binding: "y", terminal: "t", agent: "codex", pid: null }))).toBe("key_reused");
    expect(calls).toHaveLength(1);
    expect(book.replay("claude-a", "k1", ["to", "codex-b", "task k1"])?.delegation.id).toBe(first.delegation.id);
  });

  it("holds a key while its task is made, so a second request under it launches nothing", () => {
    const { book } = harness();
    const release = book.reserve("claude-a", "k1", ["open", "codex", "w", null, "x"]);
    expect(refusal(() => book.reserve("claude-a", "k1", ["open", "codex", "w", null, "x"]))).toBe("in_progress");
    release();
    expect(refusal(() => book.reserve("claude-a", "k1", ["open", "codex", "w", null, "x"]))).toBeUndefined();
  });

  it("refuses a target that waits for its person, and marks a running task waiting, waking its readers and cards", async () => {
    const { book, make, env, deliver, status, frames } = harness();
    env.waiting.add("codex-b");
    expect(refusal(() => make("claude-a", "codex-b", "k1"))).toBe("waiting");
    expect(book.list()).toHaveLength(0);
    env.waiting.delete("codex-b");
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    const since = book.get(delegation.id)!.updated_at;
    const told = frames.length;
    const reader = new AbortController();
    const changed = book.changed(reader.signal);
    status("codex-b", "blocked");
    await changed;
    expect(book.get(delegation.id)).toMatchObject({ waiting: true });
    expect(book.get(delegation.id)!.updated_at).toBeGreaterThan(since);
    expect(frames.length).toBeGreaterThan(told);
  });

  it("moves every change past the last one of any task, so a pane-wide reader sees two in the same millisecond", () => {
    const { book, make } = harness();
    const first = make("claude-a", "codex-b", "k1").delegation;
    const second = make("claude-c", "codex-b", "k2").delegation;
    expect(second.updated_at).toBeGreaterThan(first.updated_at);
    expect(book.list("codex-b").filter((each) => each.updated_at > first.updated_at)).toHaveLength(1);
  });

  it("follows its own send's receipt only, and ends once", async () => {
    const { book, make, receipt, deliver } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    receipt(delegation.id, "claude-a", "finished");
    receipt("00000000-0000-4000-8000-999999999999", "codex-b", "finished");
    expect(book.get(delegation.id)?.state).toBe("sent");
    await deliver(delegation.id, "codex-b", "turn-1");
    expect(book.get(delegation.id)).toMatchObject({ state: "working", turn_id: "turn-1" });
    receipt(delegation.id, "codex-b", "finished");
    receipt(delegation.id, "codex-b", "failed");
    expect(book.get(delegation.id)?.state).toBe("done");
    expect(book.runsDelegated("codex-b")).toBe(false);
  });

  it("calls a send refused before anything was typed failed, and one the PC cannot confirm unknown, freeing the pane and the way back", async () => {
    const { book, make, sends } = harness();
    const refused = make("claude-a", "codex-b", "k1").delegation;
    sends[0]!.end({ refused: { code: "pending_target_changed", message: "changed" } });
    await Promise.resolve(); await Promise.resolve();
    expect(book.get(refused.id)?.state).toBe("failed");
    const lost = make("claude-a", "codex-b", "k2").delegation;
    sends[1]!.end({ unknown: true });
    await Promise.resolve(); await Promise.resolve();
    expect(book.get(lost.id)?.state).toBe("unknown");
    expect(book.runsDelegated("codex-b")).toBe(false);
    expect(refusal(() => make("codex-b", "claude-a", "k3"))).toBeUndefined();
  });

  it("stops a send still on its way, and lifts its loop edge only once the abort is certain", async () => {
    const { book, make, sends, calls } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    const cancel = book.cancel(delegation.id, "claude-a", true);
    expect(sends[0]!.aborted).toBe(true);
    // until the send answers, the task is still the delegator's on its way: the way back stays closed
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBe("loop");
    sends[0]!.end({ refused: { code: "read_only", message: "aborted" } });
    expect(await cancel).toMatchObject({ state: "cancelled", taken_back: true });
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual([]);
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBeUndefined();
  });

  it("goes on to the turn's own interrupt when a send's abort came too late, never calling it cancelled before", async () => {
    const { book, make, sends, receipt, status, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    const cancel = book.cancel(delegation.id, "claude-a", false);
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    status("codex-b", "working");
    sends[0]!.end({ sent: true });
    expect(await cancel).toMatchObject({ state: "working", cancel_requested: true });
    expect(interrupts()).toEqual(["interrupt codex-b"]);
  });

  it("refuses a cancel by a pane that did not delegate the task, and types nothing", async () => {
    const { book, make, deliver, status, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-other", false))).toBe("not_delegator");
    expect(await refusedAsync(() => book.cancel(delegation.id, "codex-b", false))).toBe("not_delegator");
    expect(interrupts()).toEqual([]);
    expect(await refusedAsync(() => book.cancel("00000000-0000-4000-8000-000000000404", "claude-a", false))).toBe("not_found");
  });

  it("interrupts a task's turn once, however often it is cancelled, and the turn's own end says cancelled", async () => {
    const { book, make, deliver, status, receipt, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    expect(await book.cancel(delegation.id, "claude-a", false)).toMatchObject({ state: "working", cancel_requested: true });
    // the receipt and the rest are still on their way: a second and a concurrent cancel write nothing more
    await Promise.all([book.cancel(delegation.id, "claude-a", true), book.cancel(delegation.id, undefined, false)]);
    expect(interrupts()).toEqual(["interrupt codex-b"]);
    expect(book.get(delegation.id)?.taken_back).toBe(true);
    receipt(delegation.id, "codex-b", "cancelled");
    expect(book.get(delegation.id)?.state).toBe("cancelled");
  });

  it("never sends the interrupt while the target does not show the turn running: an agent at rest takes Ctrl+C as quit", async () => {
    const { book, make, deliver, status, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    // the turn started on the agent's own server, and its terminal does not show it yet (seen live: Codex quit)
    await deliver(delegation.id, "codex-b", "turn-1");
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    status("codex-b", "blocked");
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("asks_person");
    expect(interrupts()).toEqual([]);
    expect(book.get(delegation.id)?.state).toBe("working");
  });

  it("writes no interrupt once the pane runs another program, or the runtime the task was made in was replaced", async () => {
    const { book, make, deliver, status, env, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    env.occupant = false;
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    env.occupant = true;
    env.runtime = 2;
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    expect(interrupts()).toEqual([]);
  });

  it("ends every open task when the runtime is replaced, stopping a send on its way", () => {
    const { book, make, sends } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    book.runtimeReplaced();
    expect(sends[0]!.aborted).toBe(true);
    expect(book.get(delegation.id)?.state).toBe("unknown");
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBeUndefined();
  });

  it("follows a pane herdr moved, and ends the tasks of a pane that ended", async () => {
    const { book, make, deliver, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    book.observe({ type: "pane-moved", from: "codex-b", to: "codex-b2" });
    expect(book.get(delegation.id)?.to).toBe("codex-b2");
    expect(book.runsDelegated("codex-b2")).toBe(true);
    expect(refusal(() => make("codex-b2", "claude-a", "k2"))).toBe("loop");
    book.observe({ type: "pane-exited", pane_id: "codex-b2" });
    expect(book.get(delegation.id)?.state).toBe("unknown");
    expect(await book.cancel(delegation.id, "claude-a", false)).toMatchObject({ state: "unknown" });
    expect(interrupts()).toEqual([]);
  });

  it("checks the turn still runs right before the write, and writes nothing once it rested meanwhile", async () => {
    const { book, make, deliver, status, hooks, interrupts } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    hooks.beforeWrite = () => { status("codex-b", "idle"); };
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    expect(interrupts()).toEqual([]);
    expect(book.get(delegation.id)?.cancel_requested).toBeUndefined();
  });

  it("never calls a task cancelled when its interrupt was refused, even if its turn ended meanwhile", async () => {
    const { book, make, deliver, status, receipt, hooks } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    hooks.beforeWrite = () => { receipt(delegation.id, "codex-b", "outcome_unknown"); status("codex-b", "idle"); };
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    expect(book.get(delegation.id)).toMatchObject({ state: "unknown" });
    expect(book.get(delegation.id)?.cancel_requested).toBeUndefined();
  });

  it("calls a turn whose end arrives while its written interrupt is on its way cancelled, not unknown", async () => {
    const { book, make, deliver, status, receipt, hooks } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    // the interrupt landed, and the turn's end came back before the write's own answer did (seen live)
    hooks.afterWrite = () => { receipt(delegation.id, "codex-b", "outcome_unknown"); };
    expect(await book.cancel(delegation.id, "claude-a", true)).toMatchObject({ state: "cancelled", cancel_requested: true, taken_back: true });
  });

  it("refuses to interrupt a target that took another task or message after this one", async () => {
    const { book, make, deliver, status, env, interrupts } = harness();
    const first = make("claude-a", "claude-b", "k1").delegation;
    await deliver(first.id, "claude-b");
    status("claude-b", "working");
    const second = make("codex-c", "claude-b", "k2").delegation;
    await deliver(second.id, "claude-b");
    expect(await refusedAsync(() => book.cancel(first.id, "claude-a", false))).toBe("superseded");
    const typedAfter = make("claude-a", "claude-d", "k3").delegation;
    await deliver(typedAfter.id, "claude-d");
    status("claude-d", "working");
    // a person typed into the target since: its running turn may be theirs
    env.typed.set("claude-d", 1);
    expect(await refusedAsync(() => book.cancel(typedAfter.id, "claude-a", false))).toBe("superseded");
    expect(interrupts()).toEqual([]);
  });

  it("keeps a task typed with no turn named open, following the target's status, a run seen before its receipt included", async () => {
    const { book, make, deliver, status, interrupts } = harness();
    const { delegation } = make("claude-a", "claude-c", "k1");
    // the target started working while the send was still answering: that run is the task's
    status("claude-c", "working");
    await deliver(delegation.id, "claude-c");
    expect(book.get(delegation.id)?.state).toBe("working");
    status("claude-c", "done");
    expect(book.get(delegation.id)?.state).toBe("unknown");
    const next = make("claude-a", "claude-c", "k2").delegation;
    await deliver(next.id, "claude-c");
    expect(book.get(next.id)?.state).toBe("accepted");
    expect(await refusedAsync(() => book.cancel(next.id, "claude-a", false))).toBe("not_running");
    status("claude-c", "working");
    expect((await book.cancel(next.id, "claude-a", false)).state).toBe("cancelled");
    expect(interrupts()).toEqual(["interrupt claude-c"]);
  });

  it("ends a task left without a change past its deadline for real: it frees the pane, the way back and its slot", async () => {
    const { book, make, deliver, advance } = harness();
    const ids: string[] = [];
    for (let at = 0; at < DELEGATION_LIMIT; at++) {
      const { delegation } = make(`claude-${at}`, "claude-b", `k${at}`);
      await deliver(delegation.id, "claude-b");
      ids.push(delegation.id);
    }
    expect(refusal(() => make("x", "claude-z", "next"))).toBe("limit");
    // each change moves the book's clock at least a millisecond, so its deadlines run a little past the wall's
    advance(DELEGATION_IDLE_MS + 1_000);
    expect(book.runsDelegated("claude-b")).toBe(false);
    expect(book.get(ids[0]!)?.state).toBe("unknown");
    advance(DELEGATION_KEEP_MS + 1_000);
    expect(book.list()).toEqual([]);
    expect(refusal(() => make("claude-b", "claude-0", "back"))).toBeUndefined();
  });

  it("answers at once a reader past the cap of waiting readers, and lets every waiting reader go", async () => {
    const { book } = harness();
    const stop = new AbortController();
    const waiting = Array.from({ length: DELEGATION_WAITERS }, () => book.changed(stop.signal));
    const readers = waiting.filter((each): each is Promise<void> => each !== false);
    expect(readers).toHaveLength(DELEGATION_WAITERS);
    expect(book.changed(stop.signal)).toBe(false);
    stop.abort();
    await Promise.all(readers);
    expect(book.changed(new AbortController().signal)).not.toBe(false);
  });

  it("does nothing at all while no task is delegated: no reads, no frames, no timer", () => {
    const { book, calls, frames, receipt, status } = harness();
    expect(book.list()).toEqual([]);
    expect(book.open()).toBe(false);
    expect(book.runsDelegated("codex-b")).toBe(false);
    receipt("00000000-0000-4000-8000-000000000001", "codex-b", "accepted", { accepted_at: 1 });
    status("codex-b", "working");
    expect(calls).toEqual([]);
    expect(frames).toEqual([]);
  });
});
