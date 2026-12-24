import { expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import type { AsideAnswer, AsideQuestion } from "../protocol/v1.ts";
import { Asides } from "./aside.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** Asks a pane beside its conversation; its agent answers with what `sh` prints for `script`, which has the words on its standard input. */
function asked(script: string, folder = tmpdir()) {
  const cleared: string[] = [], aside = { copies: true, run: (_record: string, _folder: string, input: string) => ({ argv: ["sh", "-c", script], input, folder, left: "copy" }), read: (line: string) => agentOf("claude")!.aside!.read(line), clear: async (left: string) => { cleared.push(left); } };
  const chats = { find: async () => ({ agent: { aside }, chat: { conversation: "c", record: "", records: {} } }) } as unknown as Chats;
  const asides = new Asides({ running: async () => ({ folder }) } as unknown as Runtime, chats);
  const ask = (more: Partial<AsideQuestion> = {}): Response => asides.ask("p", { conversation: "c", question: "why?", before: [], ...more }, undefined);
  return { cleared, ask, said: async (more?: Partial<AsideQuestion>) => await ask(more).json() as AsideAnswer };
}
const says = (more: object): string => `echo '${JSON.stringify({ type: "result", is_error: false, ...more })}'`;

it("answers beside the conversation, with what was asked there before, and leaves nothing behind", async () => {
  const folder = mkdtempSync(join(tmpdir(), "aside-")), { said, cleared } = asked(`cat > words; ${says({ result: " so " })}`, folder);
  try {
    expect(await said({ before: [{ question: "what?", answer: "that" }] })).toEqual({ answer: "so" });
    expect(readFileSync(join(folder, "words"), "utf8")).toMatch(/Question: what\?\nAnswer: that\n\nSide question: why\?$/);
    expect(cleared).toEqual(["copy"]);
  } finally { rmSync(folder, { recursive: true }); }
});

it("says why there is no answer", async () => {
  expect(await asked(says({ is_error: true, result: "401" })).said()).toEqual({ failed: "failed" });
  expect(await asked("true").said()).toEqual({ failed: "failed" });
  // the pane is in another conversation by now
  expect(await asked(says({ result: "so" })).said({ conversation: "b" })).toEqual({ failed: "conversation" });
});

it("asks four at once at most, and stops one that nobody waits for", async () => {
  const { ask, said, cleared } = asked("sleep 20"), open = Array.from({ length: 4 }, () => ask());
  await Bun.sleep(300);
  expect(await said()).toEqual({ failed: "busy" });
  for (const one of open) await one.body!.cancel();
  await Bun.sleep(300);
  expect(cleared.length).toBe(4);
}, 5_000);

it("reads the answer in what each program prints", () => {
  const read = (agent: string, ...lines: object[]) => lines.map((line) => agentOf(agent)!.aside!.read(JSON.stringify(line))).filter(Boolean);
  expect(read("codex", { type: "thread.started" }, { type: "item.completed", item: { type: "agent_message", text: "so" } }, { type: "turn.failed" })).toEqual([{ text: "so" }, { failed: true }]);
  const left = "0b8d5a2e-52f3-4f0e-9d8b-0d1c3f3b5a11";
  expect(read("agy", { status: "SUCCESS", response: "so", conversation_id: left }, { status: "ERROR", conversation_id: "../.." })).toEqual([{ left, text: "so" }, { failed: true }]);
  const says = (stopReason: string) => ({ type: "message_end", message: { role: "assistant", stopReason, content: [{ type: "text", text: "so" }] } });
  expect(read("omo", says("toolUse"), says("stop"), says("error"))).toEqual([{ text: "so" }, { failed: true }]);
});
