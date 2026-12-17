import { describe, expect, it } from "bun:test";
import type { DelegationsFrame } from "../../../packages/protocol/delegation.ts";
import type { TaskReceipt } from "../../../packages/protocol/session-turn.ts";
import { DELEGATION_SEND_MS, DelegationBook, DelegationRefused, type DelegationPorts } from "./delegations.ts";

function harness(over: Partial<DelegationPorts> = {}) {
  const calls: string[] = [];
  const frames: DelegationsFrame[] = [];
  const waiting = new Set<string>();
  const typed = new Map<string, number>();
  let clock = 1_000;
  let beforeWrite: (() => Promise<void> | void) | undefined;
  let afterWrite: (() => Promise<void> | void) | undefined;
  let ids = 0;
  const ports: DelegationPorts = {
    waiting: (pane) => waiting.has(pane),
    typed: (pane) => typed.get(pane) ?? 0,
    interrupt: async (pane, still) => {
      if (beforeWrite) await beforeWrite();
      if (!still()) return false;
      calls.push(`interrupt ${pane}`);
      if (afterWrite) await afterWrite();
      return true;
    },
    publish: (frame) => { frames.push(frame); },
    now: () => clock,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    ...over,
  };
  const book = new DelegationBook(ports);
  const receipt = (id: string, pane: string, state: TaskReceipt["state"], extra: Partial<TaskReceipt> = {}) =>
    book.receipt({ type: "task-receipt", pane_id: pane, request_id: id, state, ...extra });
  return { book, calls, frames, waiting, typed, receipt, atWrite: (run: () => Promise<void> | void) => { beforeWrite = run; },
    afterWriting: (run: () => Promise<void> | void) => { afterWrite = run; }, tick: (ms: number) => { clock += ms; } };
}

const agentOf = (pane: string) => pane.startsWith("codex") ? "codex" : "claude";
const create = (book: DelegationBook, from: string, to: string, message: string, key: string) =>
  book.create(from, to, message, key, { from: agentOf(from), to: agentOf(to) });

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
    const { book } = harness();
    create(book, "claude-a", "codex-b", "implement it", "k1");
    expect(refusal(() => create(book, "codex-b", "claude-a", "review my work", "k2"))).toBe("loop");
    create(book, "codex-b", "codex-c", "write the tests", "k3");
    expect(refusal(() => create(book, "codex-c", "claude-a", "ask the lead", "k4"))).toBe("loop");
    expect(refusal(() => create(book, "claude-a", "claude-a", "talk to myself", "k5"))).toBe("self");
    // a pane two tasks reach is no loop
    expect(refusal(() => create(book, "claude-a", "codex-c", "also this", "k6"))).toBeUndefined();
  });

  it("lets a task go back once the one it would loop through ended", () => {
    const { book, receipt } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "finished");
    expect(refusal(() => create(book, "codex-b", "claude-a", "please review", "k2"))).toBeUndefined();
  });

  it("answers a repeated key with the task it made, and refuses the key for another task", () => {
    const { book } = harness();
    const first = create(book, "claude-a", "codex-b", "implement it", "k1");
    const again = create(book, "claude-a", "codex-b", "implement it", "k1");
    expect(again).toEqual({ delegation: first.delegation, replayed: true });
    expect(refusal(() => create(book, "claude-a", "codex-b", "something else", "k1"))).toBe("key_reused");
    expect(refusal(() => create(book, "claude-a", "codex-c", "implement it", "k1"))).toBe("key_reused");
    expect(book.list()).toHaveLength(1);
    // the same key from another delegator is another task
    expect(create(book, "claude-x", "codex-b", "implement it", "k1").replayed).toBe(false);
  });

  it("refuses a target that waits for its person, and marks a running task waiting while its card is up", () => {
    const { book, waiting } = harness();
    waiting.add("codex-b");
    expect(refusal(() => create(book, "claude-a", "codex-b", "implement it", "k1"))).toBe("waiting");
    expect(book.list()).toHaveLength(0);
    waiting.delete("codex-b");
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    expect(book.runsDelegated("codex-b")).toBe(true);
    expect(book.runsDelegated("claude-a")).toBe(false);
    waiting.add("codex-b");
    expect(book.get(delegation.id)?.waiting).toBe(true);
  });

  it("follows its own send's receipt only, and ends once", () => {
    const { book, receipt } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "claude-a", "finished");
    receipt("00000000-0000-4000-8000-999999999999", "codex-b", "finished");
    expect(book.get(delegation.id)?.state).toBe("sent");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    expect(book.get(delegation.id)).toMatchObject({ state: "working", turn_id: "turn-1" });
    receipt(delegation.id, "codex-b", "finished");
    receipt(delegation.id, "codex-b", "failed");
    expect(book.get(delegation.id)?.state).toBe("done");
    expect(book.runsDelegated("codex-b")).toBe(false);
  });

  it("reads a send no receipt ever answered as unknown, never as still going", () => {
    const { book, tick } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    tick(DELEGATION_SEND_MS + 1);
    expect(book.get(delegation.id)?.state).toBe("unknown");
  });

  it("refuses a cancel by a pane that did not delegate the task, and types nothing", async () => {
    const { book, receipt, calls } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-other", false))).toBe("not_delegator");
    expect(await refusedAsync(() => book.cancel(delegation.id, "codex-b", false))).toBe("not_delegator");
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual([]);
    expect(await refusedAsync(() => book.cancel("00000000-0000-4000-8000-000000000404", "claude-a", false))).toBe("not_found");
  });

  it("interrupts the target's turn for the delegator or a person, and the turn's own end says cancelled", async () => {
    const { book, receipt, calls } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    book.paneStatus("codex-b", "working");
    const cancelled = await book.cancel(delegation.id, "claude-a", false);
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual(["interrupt codex-b"]);
    expect(cancelled).toMatchObject({ state: "working", cancel_requested: true });
    receipt(delegation.id, "codex-b", "cancelled");
    expect(book.get(delegation.id)?.state).toBe("cancelled");
    const second = create(book, "claude-a", "codex-b", "another", "k2").delegation;
    receipt(second.id, "codex-b", "accepted", { accepted_at: 2 });
    receipt(second.id, "codex-b", "started", { turn_id: "turn-2" });
    book.paneStatus("codex-b", "working");
    await book.cancel(second.id, undefined, true);
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual(["interrupt codex-b", "interrupt codex-b"]);
    expect(book.get(second.id)?.taken_back).toBe(true);
  });

  it("refuses to interrupt a target that took another message after the task", async () => {
    const { book, receipt, calls, typed } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    receipt("00000000-0000-4000-8000-0000000000aa", "codex-b", "accepted", { accepted_at: 2 });
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("superseded");
    const typedAfter = create(book, "claude-a", "claude-c", "summarise", "k2").delegation;
    receipt(typedAfter.id, "claude-c", "accepted", { accepted_at: 3 });
    receipt(typedAfter.id, "claude-c", "outcome_unknown");
    book.paneStatus("claude-c", "working");
    // a person typed into the target since: its running turn may be theirs
    typed.set("claude-c", 1);
    expect(await refusedAsync(() => book.cancel(typedAfter.id, "claude-a", false))).toBe("superseded");
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual([]);
  });

  it("keeps a task typed with no turn named open, following the target's status, and interrupts it only while it runs", async () => {
    const { book, receipt, calls } = harness();
    const { delegation } = create(book, "claude-a", "claude-c", "summarise", "k1");
    receipt(delegation.id, "claude-c", "accepted", { accepted_at: 1 });
    // Claude names no turn: its receipt ends unknown at once, and the task stays open for the cards and a cancel
    receipt(delegation.id, "claude-c", "outcome_unknown");
    expect(book.get(delegation.id)?.state).toBe("accepted");
    expect(book.runsDelegated("claude-c")).toBe(true);
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    book.paneStatus("claude-other", "working");
    expect(book.get(delegation.id)?.state).toBe("accepted");
    book.paneStatus("claude-c", "working");
    expect(book.get(delegation.id)?.state).toBe("working");
    expect((await book.cancel(delegation.id, "claude-a", false)).state).toBe("cancelled");
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual(["interrupt claude-c"]);
  });

  it("ends a task typed with no turn named as unknown once its target rests after running it", () => {
    const { book, receipt } = harness();
    const { delegation } = create(book, "claude-a", "claude-c", "summarise", "k1");
    receipt(delegation.id, "claude-c", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "claude-c", "outcome_unknown");
    book.paneStatus("claude-c", "idle");
    expect(book.get(delegation.id)?.state).toBe("accepted");
    book.paneStatus("claude-c", "working");
    book.paneStatus("claude-c", "done");
    expect(book.get(delegation.id)?.state).toBe("unknown");
    expect(book.runsDelegated("claude-c")).toBe(false);
  });

  it("never sends the interrupt while the target does not show the turn running: an agent at rest takes Ctrl+C as quit", async () => {
    const { book, receipt, calls } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    // the turn started on the agent's own server, and its terminal does not show it yet (seen live: Codex quit)
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    book.paneStatus("codex-b", "blocked");
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("asks_person");
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual([]);
    expect(book.get(delegation.id)?.state).toBe("working");
  });

  it("checks the turn still runs right before the write, and writes nothing once it rested meanwhile", async () => {
    const { book, receipt, calls, atWrite } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    book.paneStatus("codex-b", "working");
    atWrite(() => { book.paneStatus("codex-b", "idle"); });
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", false))).toBe("not_running");
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual([]);
    expect(book.get(delegation.id)?.cancel_requested).toBeUndefined();
  });

  it("calls a turn whose end arrives while its interrupt is on its way cancelled, not unknown", async () => {
    const { book, receipt, afterWriting } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    book.paneStatus("codex-b", "working");
    // the interrupt landed, and the turn's end came back before the write's own answer did (seen live)
    afterWriting(() => { receipt(delegation.id, "codex-b", "outcome_unknown"); });
    await book.cancel(delegation.id, "claude-a", true);
    expect(book.get(delegation.id)).toMatchObject({ state: "cancelled", cancel_requested: true, taken_back: true });
  });

  it("refuses to interrupt a Codex task still queued behind another turn", async () => {
    const { book, receipt, calls } = harness();
    const { delegation } = create(book, "claude-a", "codex-b", "implement it", "k1");
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    expect(await refusedAsync(() => book.cancel(delegation.id, "claude-a", true))).toBe("not_running");
    expect(calls.filter((call) => call.startsWith("interrupt"))).toEqual([]);
  });

  it("does nothing at all while no task is delegated: no reads, no frames", () => {
    const { book, calls, frames, receipt } = harness();
    expect(book.list()).toEqual([]);
    expect(book.runsDelegated("codex-b")).toBe(false);
    receipt("00000000-0000-4000-8000-000000000001", "codex-b", "accepted", { accepted_at: 1 });
    book.paneStatus("codex-b", "working");
    expect(calls).toEqual([]);
    expect(frames).toEqual([]);
  });
});
