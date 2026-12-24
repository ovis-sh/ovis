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

it("gives nobody the words that Codex tells the model in their place, and them what they did instead", async () => {
  const says = (...parts: string[]) => ({ type: "response_item", payload: { type: "message", role: "user", content: parts.map((text) => ({ type: "input_text", text })) } });
  const goal = (text: string) => says(`<codex_internal_context source="user_goal">\n${text}\n</codex_internal_context>`), review = (target: object, user_facing_hint: string) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "EnteredReviewMode", target, user_facing_hint } } });
  const done = says("<user_action>\n  <context>User initiated a review task. Here's the full review output from reviewer model.</context>\n  <action>review</action>\n  <results>\n  Two names are unclear.\n  </results>\n  </user_action>\n");
  const pasted = "What is this?\n<user_action>\n  <action>review</action>\n</user_action>", file = join(folder, "own.jsonl");
  writeFileSync(file, [
    says("# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nBe short.\n</INSTRUCTIONS>", "<environment_context>\n  <cwd>/work</cwd>\n</environment_context>"),
    says("<recommended_plugins>\n- Drive\n</recommended_plugins>"), says('<codex_internal_context source="goal">\nContinue working toward the goal.\n</codex_internal_context>'), says('<hook_prompt hook_run_id="h1">Run the tests first.</hook_prompt>'), says("<turn_aborted>\nThe user interrupted.\n</turn_aborted>"),
    goal('User set the goal: "All \\"slow\\" tests pass"\nUser set goal status: "active".'), goal('User set goal status: "paused".'), goal("User set the goal: [objective omitted; exceeds the evidence limit]."), goal("User cleared the goal."),
    review({ type: "custom", instructions: "Look at the names" }, "Look at the names"), done, review({ type: "baseBranch", branch: "main" }, "changes against 'main'"), done,
    says("<heartbeat>\n  <automation_id>a1</automation_id>\n  <current_time_iso>2026-12-25T05:00:00Z</current_time_iso>\n  <instructions>\nLook for new issues.\n  </instructions>\n</heartbeat>\n"), says("<realtime_delegation>\n  <input>Is a &lt; b?</input>\n  <transcript_delta>user: Is a &lt; b?</transcript_delta>\n</realtime_delegation>"),
    says(pasted), says("<project>\nmine\n</project>"),
  ].map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => "text" in entry && `${entry.type}: ${entry.text}`)).toEqual([
    'user: /goal All "slow" tests pass', "user: /goal pause", "user: /goal …", "user: /goal clear", "user: /review Look at the names", "user: /review", "note: changes against 'main'",
    "user: Look for new issues.", "user: Is a < b?", `user: ${pasted}`, "user: <project>\nmine\n</project>",
  ]);
});
