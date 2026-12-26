import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { OVIS_CLAUDE_SOURCE, sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { ClientMessage } from "../../../packages/protocol/protocol.ts";
import type { PaneInfo } from "../../../packages/protocol/runtime-api.ts";
import { claudeSeen } from "../agents/claude/claude-generation.ts";
import { machineClaudePane } from "../agents/claude/claude-selection.ts";
import * as machine from "../agents/claude/machine-transcript.ts";
import * as herdr from "../herdr/client.ts";
import { HerdrError } from "../herdr/client.ts";
import { inputController, ovisWriter } from "../terminal/input-ledger.ts";
import { sendToMachineClaude } from "./machine-claude-send.ts";

const pane = { pane_id: "t1", terminal_id: "term-t1", agent: "claude", agent_status: "idle", agent_session: null } as unknown as PaneInfo;
const names = ["OVIS_HC_MACHINE", "OVIS_HC_MACHINE_ID"] as const;
const before = names.map((name) => process.env[name]);
let session: string, typed: string[], restore: (() => void)[];

beforeEach(() => {
  process.env["OVIS_HC_MACHINE"] = "lab";
  process.env["OVIS_HC_MACHINE_ID"] = "id";
  session = "one";
  typed = [];
  const look = spyOn(machine, "machineClaude").mockImplementation(async () => ({ pid: 7, session }));
  const get = spyOn(herdr, "paneGet").mockImplementation(async () => pane as never);
  // as the ledger does: the confirmation, then the guard, then the write
  const prompt = spyOn(inputController, "promptAgent").mockImplementation(async (_writer, _pane, text, guard, confirm) => {
    if ((confirm && !await confirm()) || (guard && !guard())) throw new HerdrError("cancelled", "refused");
    typed.push(text);
  });
  restore = [look, get, prompt].map((spy) => () => spy.mockRestore());
});
afterEach(() => {
  for (const undo of restore) undo();
  names.forEach((name, at) => { if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at]; });
});

const send = (more: object = {}, mayType = () => {}) => sendToMachineClaude({ type: "submit", id: 1, pane_id: "t1", text: "hello", payload: "hello", ...more } as Extract<ClientMessage, { type: "submit" }>,
  "hello", () => ovisWriter("composer"), () => "life", mayType).catch((error: { code?: string }) => error.code);
const target = async () => sessionBinding(await machineClaudePane(pane), "life")!;

it("sends one message through hc to the conversation it was written for", async () => {
  const bound = await target();
  expect(claudeSeen("t1")?.value).toBe("one");
  expect(JSON.parse(JSON.parse(JSON.parse(bound)[2])[2])[2]).toBe(OVIS_CLAUDE_SOURCE);
  expect(await send({ expected_target: bound })).toBe(true);
  expect(await send({ pending_target: bound, delivery: "queue" })).toBe(true);
  expect(typed).toEqual(["hello", "hello"]);
});

it("types nothing once the terminal shows another conversation, or the sender may no longer type", async () => {
  const bound = await target();
  session = "two";
  expect(await send({ expected_target: bound })).toBe("pending_target_changed");
  expect(await send({}, () => { throw new HerdrError("read_only", "no"); })).toBe("read_only");
  expect(typed).toEqual([]);
});

it("types nothing where the machine does not say which conversation is open", async () => {
  const bound = await target();
  const look = spyOn(machine, "machineClaude").mockImplementation(async () => { throw new Error("no answer"); });
  restore.push(() => look.mockRestore());
  expect(await send({ expected_target: bound })).toBe("agent_not_ready");
  expect(typed).toEqual([]);
});

it("says that a message cannot be held there", async () => {
  expect(await send({ delivery: "hold" })).toBe("agent_not_ready");
  expect(typed).toEqual([]);
});

it("leaves every other message, and every Claude of this PC, to the path it had", async () => {
  for (const more of [{ typed: true }, { resend_id: "copy" }, { clear_draft: "old" }, { withheld: "send" }]) expect(await send(more)).toBe(false);
  delete process.env["OVIS_HC_MACHINE_ID"];
  expect(await send()).toBe(false);
  expect(typed).toEqual([]);
});
