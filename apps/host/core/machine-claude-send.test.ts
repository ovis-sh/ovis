import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { OVIS_CLAUDE_SOURCE, sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { ClientMessage } from "../../../packages/protocol/protocol.ts";
import type { PaneInfo } from "../../../packages/protocol/runtime-api.ts";
import { claudeGeneration, claudeSeen } from "../agents/claude/claude-generation.ts";
import { machineClaudePane } from "../agents/claude/claude-selection.ts";
import * as machine from "../agents/claude/machine-transcript.ts";
import * as herdr from "../herdr/client.ts";
import { HerdrError } from "../herdr/client.ts";
import { inputController, ovisWriter } from "../terminal/input-ledger.ts";
import { sendToMachineClaude } from "./machine-claude-send.ts";

const pane = { pane_id: "t1", terminal_id: "term-t1", agent: "claude", agent_status: "idle", agent_session: null } as unknown as PaneInfo;
const names = ["OVIS_HC_MACHINE", "OVIS_HC_MACHINE_ID"] as const;
const before = names.map((name) => process.env[name]);
const RULE = "─".repeat(60);
const box = (row: string) => ["● Done", "", RULE, `❯ ${row}`, RULE, "  ? for shortcuts"].join("\n");
/** Claude Code 2.1.358's `/model`, which hc calls idle, and the foot of its `/resume`. */
const MENUS = [["▔".repeat(60), "  Select model", "  Your pick is the default for new sessions. For other models, use --model.", "", "    1.  Default (recommended)  Opus 5.6 · For complex work and everyday tasks",
  "    2.  Opus 5.6               For complex work and everyday tasks", "  ❯ 3.  Haiku 5.5 ✔            Fastest for quick answers", "    ▸   More models", "",
  "  ◐ Medium effort (default) ←/→ to adjust", "", "  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel"].join("\n"),
["    Reply with exactly A", "    35 minutes ago · HEAD · 608KB", "", "  ↑/↓ to navigate · space to preview · enter to resume · esc to close"].join("\n")];
let session: string, screen: string, typed: string[], unsure: number, afterwards: () => void, restore: (() => void)[];

beforeEach(() => {
  process.env["OVIS_HC_MACHINE"] = "lab";
  process.env["OVIS_HC_MACHINE_ID"] = "id";
  session = "one";
  screen = box("");
  typed = [];
  unsure = 0;
  afterwards = () => {};
  const look = spyOn(machine, "machineClaude").mockImplementation(async () => ({ pid: 7, session }));
  const get = spyOn(herdr, "paneGet").mockImplementation(async () => pane as never);
  // as the ledger does: the confirmation, then the guard, then the write
  const prompt = spyOn(inputController, "promptAgent").mockImplementation(async (_writer, _pane, text, guard, confirm) => {
    if ((confirm && !await confirm()) || (guard && !guard())) throw new HerdrError("cancelled", "refused");
    typed.push(text);
    afterwards();
  });
  const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen }) as never);
  restore = [look, get, prompt, read].map((spy) => () => spy.mockRestore());
});
afterEach(() => {
  for (const undo of restore) undo();
  names.forEach((name, at) => { if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at]; });
});

const send = (more: { text?: string; [name: string]: unknown } = {}, mayType = () => {}, arrived?: string) => sendToMachineClaude(
  { type: "submit", id: 1, pane_id: "t1", text: "hello", payload: "hello", ...more } as Extract<ClientMessage, { type: "submit" }>, more.text ?? "hello",
  { writer: () => ovisWriter("composer"), lifetime: () => "life", lease: () => mayType, arrived, uncertain: () => { unsure++; } }).catch((error: { code?: string }) => error.code);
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
  expect(await send({ expected_target: await target() }, () => { throw new HerdrError("read_only", "no"); })).toBe("read_only");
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
  for (const more of [{ typed: true }, { resend_id: "copy" }, { clear_draft: "old" }, { withheld: "send" }, { send_anyway: true }]) expect(await send(more)).toBe(false);
  delete process.env["OVIS_HC_MACHINE_ID"];
  expect(await send()).toBe(false);
  expect(typed).toEqual([]);
});

it("types nothing into a menu, a draft or a screen it cannot read", async () => {
  const bound = await target();
  for (screen of MENUS) expect(await send({ expected_target: bound })).toBe("agent_not_ready");
  screen = box("half a thought");
  expect(await send({ expected_target: bound })).toBe("input_draft");
  const read = spyOn(herdr, "paneRead").mockImplementation(async () => { throw new Error("no answer"); });
  restore.push(() => read.mockRestore());
  expect(await send({ expected_target: bound })).toBe("agent_not_ready");
  expect([typed, unsure]).toEqual([[], 0]);
});

it("takes Claude's own grey suggestion for an empty box", async () => {
  screen = box("\u001b[7mT\u001b[27m\u001b[2mry \"write a test\"\u001b[22m");
  expect(await send({ expected_target: await target() })).toBe(true);
});

it("is unsure of a message whose answer was lost, or that the terminal took in another conversation", async () => {
  const bound = await target();
  afterwards = () => { throw new HerdrError("timeout", "hc did not answer"); };
  expect(await send({ expected_target: bound })).toBe("submit_changed");
  afterwards = () => { session = "two"; };
  expect(await send({ expected_target: bound })).toBe("submit_changed");
  expect([typed.length, unsure]).toEqual([2, 2]);
});

it("is sure that nothing was typed where the machine refused it, not where the core here dropped a send it handed over", async () => {
  const bound = await target();
  afterwards = () => { throw new HerdrError("agent_blocked", "a dialog", true); };
  expect(await send({ expected_target: bound })).toBe("agent_blocked");
  expect(unsure).toBe(0);
  afterwards = () => { throw new HerdrError("input_draft", "held", true); };
  expect(await send({ expected_target: bound })).toBe("submit_changed");
  expect(unsure).toBe(1);
});

it("lets a command change the conversation, and keeps none for later", async () => {
  const bound = await target();
  afterwards = () => { session = "two"; };
  expect(await send({ expected_target: bound, text: "/clear" })).toBe(true);
  session = "one";
  const again = await target();
  expect(await send({ expected_target: again, text: "/exit" })).toBe(true);
  pane.agent_status = "working";
  restore.push(() => { pane.agent_status = "idle"; });
  expect(await send({ pending_target: await target(), text: "/clear", delivery: "queue" })).toBe("agent_not_ready");
  expect(typed).toEqual(["/clear", "/exit"]);
});

it("holds a message that names no conversation to the one known when it came", async () => {
  expect(await send()).toBe("pending_target_changed");
  await target();
  const arrived = claudeGeneration("t1");
  expect(await send({}, undefined, arrived)).toBe(true);
  session = "two";
  expect(await send({}, undefined, arrived)).toBe("pending_target_changed");
  expect(typed).toEqual(["hello"]);
});

it("closes a trailing backslash and a file mention, which would keep Enter from sending", async () => {
  const bound = await target();
  await send({ expected_target: bound, text: "C:\\dir\\" });
  await send({ expected_target: bound, text: "see @src/a.ts" });
  expect(typed).toEqual(["C:\\dir\\ ", "see @src/a.ts "]);
});

it("is unsure of a message hc held, as a menu opened there meanwhile may have taken it", async () => {
  const bound = await target(), now = spyOn(performance, "now");
  restore.push(() => now.mockRestore());
  now.mockReturnValue(1_000);
  afterwards = () => { now.mockReturnValue(4_000); };
  expect(await send({ expected_target: bound })).toBe("submit_changed");
  expect(unsure).toBe(1);
});

it("looks for a changed conversation after any command but those that change it", async () => {
  const bound = await target();
  afterwards = () => { session = "two"; };
  expect(await send({ expected_target: bound, text: "/deploy prod" })).toBe("submit_changed");
  expect(unsure).toBe(1);
});

it("says that nothing was typed where the call never left this PC", async () => {
  const bound = await target();
  afterwards = () => { throw new HerdrError("cancelled", "gave up"); };
  expect(await send({ expected_target: bound })).toBe("agent_not_ready");
  expect(unsure).toBe(0);
});
