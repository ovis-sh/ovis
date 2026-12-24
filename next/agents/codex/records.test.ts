import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "codex-records-"));
afterAll(() => rmSync(folder, { recursive: true }));

it("leaves out which memories an answer used, and not what is said of that", async () => {
  const notes = "<oai-mem-citation>\n<citation_entries>\nMEMORY.md:12-14|note=[how to test]\n</citation_entries>\n<rollout_ids>\n01a2a900-42de-7f63-b3f1-ee23b6a494e4\n</rollout_ids>\n</oai-mem-citation>";
  const file = join(folder, "talk.jsonl"), said = [`It is done.\n\n${notes}\n`, `They look so:\n\`\`\`\n${notes}\n\`\`\``, `First \`${notes.slice(0, 18)}\` is written, then the rest.\n${notes}`];
  writeFileSync(file, said.map((text) => `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } })}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => "text" in entry && entry.text)).toEqual(["It is done.", said[1]!, "First `<oai-mem-citation>` is written, then the rest."]);
});

it("says of its last answer that the turn ends with it, and of no word on the way", async () => {
  const file = join(folder, "phases.jsonl");
  writeFileSync(file, ["commentary", "final_answer"].map((phase) => `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", phase, content: [{ type: "output_text", text: phase }] } })}\n`).join(""));
  expect((await records.read(file))!.entries).toMatchObject([{ text: "commentary", update: true }, { text: "final_answer", ends: true }]);
  expect((await records.read(file))!.entries[0]).not.toHaveProperty("ends");
});
