import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { PaneInfo } from "../../../packages/protocol/runtime-api.ts";
import { machineClaudePane } from "../agents/claude/claude-selection.ts";
import * as machine from "../agents/claude/machine-transcript.ts";
import * as herdr from "../herdr/client.ts";
import { HerdrError } from "../herdr/client.ts";
import { inputController } from "../terminal/input-ledger.ts";
import { connectionData } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

const pane = { pane_id: "t1", terminal_id: "term-t1", agent: "claude", agent_status: "idle", agent_session: null } as unknown as PaneInfo;
const RULE = "─".repeat(60);
const names = ["OVIS_HC_MACHINE", "OVIS_HC_MACHINE_ID"] as const;
const before = names.map((name) => process.env[name]);
let typed: string[], fault: HerdrError | null, asked: () => void, answer: () => Promise<void>, restore: (() => void)[];

beforeEach(() => {
  process.env["OVIS_HC_MACHINE"] = "lab";
  process.env["OVIS_HC_MACHINE_ID"] = "id";
  typed = [];
  fault = null;
  asked = () => {};
  answer = async () => {};
  const spies = [
    spyOn(machine, "machineClaude").mockImplementation(async () => ({ pid: 7, session: "one" })),
    spyOn(herdr, "paneGet").mockImplementation(async () => pane as never),
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: [RULE, "❯ ", RULE, "  ? for shortcuts"].join("\n") }) as never),
    spyOn(inputController, "promptAgent").mockImplementation(async (_writer, _pane, text, guard, confirm) => {
      const confirmed = await confirm?.();
      asked();
      if (confirmed === false || (guard && !guard())) throw new HerdrError("cancelled", "refused");
      typed.push(text);
      await answer();
      if (fault) throw fault;
    }),
  ];
  restore = spies.map((spy) => () => spy.mockRestore());
});
afterEach(() => {
  for (const undo of restore) undo();
  names.forEach((name, at) => { if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at]; });
});

function open() {
  type Args = Parameters<typeof createPendingDelivery>[0];
  const sent: Record<string, unknown>[] = [];
  const client = { data: connectionData({ deviceId: "d", readOnly: false }), getBufferedAmount: () => 0, send: (text: string) => { sent.push(JSON.parse(text) as Record<string, unknown>); return 1; } };
  client.data.attached.set("t1", { keepSize: false, receiptResumeId: crypto.randomUUID() } as never);
  let lane: Promise<unknown> = Promise.resolve();
  const delivery = createPendingDelivery({
    options: { currentLifetime: () => "life" }, attachments: new Map(), lastTyped: new Map(), authorizeSocket: () => {}, omo: { sessionOf: () => null },
    SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0, clients: new Set([client]),
    serialize: (_pane: string, task: () => Promise<unknown>) => lane = lane.catch(() => {}).then(task), laneBusy: () => false,
    sight: () => ({ origin: null, pty: null, claim: null, write: () => {}, facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }) }),
    submitText: async () => { throw new Error("the path of a Claude on this PC"); }, clientSnapshot: async () => ({ panes: [pane] }),
  } as unknown as Args);
  const submit = async (frame: object) => {
    await delivery.pendingFrames.submit(client as never, { type: "submit", pane_id: "t1", text: "deploy", payload: "deploy", agent_only: true, ...frame } as never);
    return sent.filter((message) => message["type"] === "submit-result").at(-1);
  };
  return { client, delivery, submit };
}
const target = async () => sessionBinding(await machineClaudePane(pane), "life")!;

for (const queued of [false, true]) {
  const way = (bound: string) => queued ? { delivery: "queue", queue_agent: "claude", pending_target: bound } : { expected_target: bound };
  const kind = queued ? "queued" : "immediate";

  it(`never types ${kind} text again for a draft whose answer was lost`, async () => {
    const { submit } = open(), frame = { ...way(await target()), command_key: crypto.randomUUID() };
    fault = new HerdrError("timeout", "hc did not answer");
    expect(await submit({ ...frame, id: 1 })).toMatchObject({ ok: false, code: "submit_changed" });
    fault = null;
    expect(await submit({ ...frame, id: 2 })).toMatchObject({ ok: false, code: "submit_changed" });
    expect(typed).toEqual(["deploy"]);
  });

  it(`says ${kind} text sent again before its answer came may be typed already`, async () => {
    const { submit } = open(), frame = { ...way(await target()), command_key: crypto.randomUUID() };
    const written = Promise.withResolvers<void>(), { promise, resolve } = Promise.withResolvers<void>();
    answer = () => { written.resolve(); return promise; };
    const first = submit({ ...frame, id: 1 });
    await written.promise;
    expect(await submit({ ...frame, id: 2 })).toMatchObject({ id: 2, ok: false, code: "submit_changed" });
    resolve();
    expect(await first).toMatchObject({ id: 1, ok: true });
    expect(typed).toEqual(["deploy"]);
  });

  it(`types no ${kind} text for a page that left the pane while the machine was asked`, async () => {
    const { client, delivery, submit } = open(), frame = way(await target());
    asked = () => { delivery.holdPending(client as never, "t1"); };
    expect(await submit({ ...frame, id: 1 })).toMatchObject({ ok: false, code: "pending_lease_lost" });
    expect(typed).toEqual([]);
  });
}

for (const back of [false, true]) it(`types nothing for a page that ${back ? "left and came back" : "left"} while its message waited for the pane`, async () => {
  const { client, delivery, submit } = open(), bound = await target(), attached = client.data.attached.get("t1")!;
  client.data.attached.delete("t1");
  const sending = submit({ expected_target: bound, id: 1 });
  delivery.holdPending(client as never, "t1");
  if (back) client.data.attached.set("t1", attached);
  expect(await sending).toMatchObject({ ok: false, code: "pending_lease_lost" });
  expect(typed).toEqual([]);
});
