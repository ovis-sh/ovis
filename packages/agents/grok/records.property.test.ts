import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";
import type { Json } from "../jsonl.ts";

const records = agentOf("grok")!.records!, root = mkdtempSync(join(tmpdir(), "grok-records-"));
afterAll(() => rmSync(root, { recursive: true }));

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const words = fc.oneof(fc.string({ minLength: 1, maxLength: 40 }), fc.constantFrom("Look at `a.ts`:\n\n```ts\nlet a\n```", "빌드해 줘", "[image]", "a <system-reminder> in it")).map((text) => text.trim()).filter((text) => text !== "" && !"<system-reminder>".startsWith(text));
/** A picture as Grok keeps it, and whether a chat can draw it. */
const picture = fc.constantFrom({ type: "image", data: PNG, mimeType: "image/png" }, { type: "image", data: PNG, mimeType: "image/tiff" });
const drawn = ({ mimeType }: { mimeType: string }): boolean => mimeType === "image/png";
const does = fc.oneof(
  fc.record({ kind: fc.constant("says" as const), text: words }),
  fc.record({ kind: fc.constant("thinks" as const), text: words }),
  fc.record({ kind: fc.constant("calls" as const), path: fc.stringMatching(/^[a-z]{1,8}\.ts$/), said: fc.option(words, { nil: undefined }), pictures: fc.array(picture, { maxLength: 2 }), fails: fc.boolean() }),
  fc.record({ kind: fc.constant("is refused" as const), text: words }),
  fc.record({ kind: fc.constant("sums up" as const), text: words }),
);
const turn = fc.record({ text: words, pictures: fc.array(picture, { maxLength: 2 }), hidden: fc.boolean(), /** Grok says itself what wakes it. */ wakes: fc.boolean(), model: fc.constantFrom("grok-4.7", "gpt-5.6-luna", undefined), does: fc.array(does, { maxLength: 6 }), stopped: fc.boolean() });

const seenIn = (entries: readonly Entry[]): unknown[][] => entries.map((entry) => entry.type === "tool" ? ["tool", entry.summary, entry.ok, entry.pictures ?? 0]
  : entry.type === "note" ? [entry.of ?? "note", entry.text, ...entry.failed ? ["failed"] : []] : entry.type === "files" ? ["files"] : [entry.type, entry.text, ..."pictures" in entry && entry.pictures ? [entry.pictures] : []]);

let made = 0;
it("shows all that Grok wrote down, by its kind and in its order, a person's pictures and those that it looked at too, and names the model that was asked last (#2481, #777)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 4 }), fc.nat(), async (turns, cut) => {
    const file = join(root, `${++made}.jsonl`), lines: Json[] = [], seen: unknown[][] = [];
    let model: string | undefined;
    const add = (update: Json): void => { lines.push({ timestamp: 1_798_048_030 + lines.length, method: "session/update", params: { sessionId: `s${made}`, update } }); };
    for (const [promptIndex, one] of turns.entries()) {
      const _meta = { promptIndex, ...one.model && { modelId: one.model }, ...one.hidden && { hideFromScrollback: true } }, text = one.wakes ? `<system-reminder>${one.text}</system-reminder>` : one.text;
      add({ sessionUpdate: "user_message_chunk", content: { type: "text", text }, _meta });
      for (const content of one.wakes ? [] : one.pictures) add({ sessionUpdate: "user_message_chunk", content, _meta });
      model = one.model ?? model;
      if (!one.hidden) seen.push(one.wakes ? ["task", one.text] : ["user", one.text], ...one.wakes ? [] : one.pictures.map((held) => drawn(held) ? ["user", "", 1] : ["user", "[image]"]));
      for (const [n, step] of one.does.entries()) switch (step.kind) {
        case "says": add({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: step.text } }); seen.push(["text", step.text]); break;
        case "thinks": add({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.text } }); seen.push(["thinking", step.text]); break;
        case "calls": {
          const toolCallId = `c${promptIndex}.${n}`, name = { "x.ai/tool": { name: "read_file" } };
          add({ sessionUpdate: "tool_call", toolCallId, title: "read_file", rawInput: { path: step.path }, _meta: name });
          add({ sessionUpdate: "tool_call_update", toolCallId, kind: "read", title: `Read ${step.path}`, _meta: name });
          add({ sessionUpdate: "tool_call_update", toolCallId, status: step.fails ? "failed" : "completed", content: [...step.said === undefined ? [] : [{ type: "text", text: step.said }], ...step.pictures].map((content) => ({ type: "content", content })) });
          seen.push(["tool", step.path, !step.fails, step.pictures.filter(drawn).length]);
          break;
        }
        case "is refused": add({ sessionUpdate: "retry_state", type: "failed", message: step.text }); seen.push(["note", step.text, "failed"]); break;
        case "sums up": add({ sessionUpdate: "auto_compact_completed", tokens_before: 9, tokens_after: 3, summary_preview: step.text }); seen.push(["summary", step.text]);
      }
      add({ sessionUpdate: "turn_completed", stop_reason: one.stopped ? "cancelled" : "end_turn" });
      if (one.stopped) seen.push(["stop", "Turn cancelled"]);
    }
    const all = lines.map((line) => `${JSON.stringify(line)}\n`), at = cut % all.length;
    writeFileSync(file, all.slice(0, at).join(""));
    const first = at > 0 ? (await records.read(file, { files: true }))! : { entries: [], after: "0" };
    appendFileSync(file, all.slice(at).join(""));
    const later = (await records.read(file, { files: true }))!, since = (await records.read(file, { after: first.after, files: true }))!;
    expect(seenIn(later.entries)).toEqual(seen);
    expect(seenIn([...new Map([...first.entries, ...since.entries].map((entry) => [entry.id, entry])).values()])).toEqual(seen);
    for (const entry of later.entries) if ("pictures" in entry && entry.pictures) expect(await records.picture!(file, entry.id, 0)).toEqual({ type: "image/png", data: PNG });
    expect(later.runs?.model?.name).toBe(model);
  }), { examples: [
    [[{ text: "What color is it?", pictures: [{ type: "image", data: PNG, mimeType: "image/png" }], hidden: false, wakes: false, model: "gpt-5.6-luna", does: [{ kind: "calls", path: "b.ts", said: undefined, pictures: [{ type: "image", data: PNG, mimeType: "image/png" }], fails: false }], stopped: false }], 0],
  ] });
});

it("names the model of a long turn though its message is pages before (#777)", async () => {
  const file = join(root, "long.jsonl"), line = (update: Json): string => `${JSON.stringify({ timestamp: 1, method: "session/update", params: { sessionId: "long", update } })}\n`;
  writeFileSync(file, line({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Go" }, _meta: { promptIndex: 0, modelId: "grok-4.7" } }) + Array.from({ length: 200 }, (_, n) => line({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${n} ${"long ".repeat(2_000)}` } })).join(""));
  const page = (await records.read(file, { files: true }))!;
  expect([page.before === null, page.runs?.model]).toEqual([false, { id: "grok-4.7", name: "grok-4.7" }]);
});
