import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

it("tells where a turn ends, and that one began since, though nobody has said a word", async () => {
  const file = join(folder, "turns.jsonl"), event = (type: string, more = {}): string => `${JSON.stringify({ type: "event_msg", payload: { type, ...more } })}\n`;
  const over = async (more: string): Promise<unknown> => { appendFileSync(file, more); const { runs, entries } = (await records.read(file))!; return [runs?.over, entries.length]; };
  writeFileSync(file, "");
  expect(await over(event("task_started", { collaboration_mode_kind: "default" }))).toEqual([false, 0]);
  expect(await over(event("task_complete"))).toEqual([true, 0]);
  expect(await over(event("task_started"))).toEqual([false, 0]);
  expect(await over(event("turn_aborted", { reason: "interrupted" }))).toEqual([true, 1]);
  // what came since it was read last says it too, and nothing where nothing of it was told
  const { after } = (await records.read(file))!;
  expect((await records.read(file, { after: after! }))!.runs).toBeUndefined();
  appendFileSync(file, event("task_started"));
  expect((await records.read(file, { after: after! }))!.runs).toEqual({ over: false });
});

it("gives nobody the words that Codex tells the model in their place, and them what they did instead", async () => {
  const kept = (kind: string | undefined, ...parts: string[]) => ({ type: "response_item", payload: { type: "message", role: "user", content: parts.map((text) => ({ type: "input_text", text })), ...kind && { internal_chat_message_metadata_passthrough: { content_item_kinds: parts.map(() => kind) } } } }), says = (...parts: string[]) => kept(undefined, ...parts);
  const goal = (text: string) => says(`<codex_internal_context source="user_goal">\n${text}\n</codex_internal_context>`), review = (target: object, user_facing_hint: string) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "EnteredReviewMode", target, user_facing_hint } } });
  const done = says("<user_action>\n  <context>User initiated a review task. Here's the full review output from reviewer model.</context>\n  <action>review</action>\n  <results>\n  Two names are unclear.\n  </results>\n  </user_action>\n");
  const long = "Read all of it. ".repeat(50).trim(), set = (objective: string, more: object) => ({ type: "event_msg", payload: { type: "thread_goal_updated", threadId: "t1", goal: { objective, status: "active" }, ...more } }), voice = (input: string, said: string, source = "") => says(`<realtime_delegation>\n${source}  <input>${input}</input>\n  <transcript_delta>${said}</transcript_delta>\n</realtime_delegation>`);
  const schedule = "<heartbeat>\n  <automation_id>a1</automation_id>\n  <instructions>\nLook for new issues, not in <instructions>x</instructions>.\n  </instructions>\n</heartbeat>", asks = '<codex_internal_context source="user_goal">\nUser cleared the goal.\n</codex_internal_context>\nWhat does this mean?';
  const pasted = "What is this?\n<user_action>\n  <action>review</action>\n</user_action>", file = join(folder, "own.jsonl");
  writeFileSync(file, [
    says("# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nBe short.\n</INSTRUCTIONS>", "<environment_context>\n  <cwd>/work</cwd>\n</environment_context>"),
    says("<recommended_plugins>\n- Drive\n</recommended_plugins>"), says('<codex_internal_context source="goal">\nContinue working toward the goal.\n</codex_internal_context>'), says('<hook_prompt hook_run_id="h1">Run the tests first.</hook_prompt>'), says("<turn_aborted>\nThe user interrupted.\n</turn_aborted>"),
    goal('User set the goal: "All \\"slow\\" tests pass"\nUser set goal status: "active".'), set('All "slow" tests pass', {}), goal('User set goal status: "paused".'), goal('User set goal status: "active".'), set(long, { turnId: "t1" }), goal("User set the goal: [objective omitted; exceeds the evidence limit]."), set(long, {}), goal("User cleared the goal."),
    review({ type: "custom", instructions: "Look at the names" }, "Look at the names"), done, { type: "event_msg", payload: { type: "entered_review_mode", target: { type: "baseBranch", branch: "main" }, user_facing_hint: "changes against 'main'" } }, done,
    says(schedule), kept("user.heartbeat", schedule), kept("user.text", schedule), voice("Is a &lt; b?", "user: Is a &lt; b?"), voice("The user just ended their realtime session.", "assistant: It is.\nuser: Thanks\nBye", "  <source>transcript_tail_flush</source>\n"), says(asks), kept("user.text", asks),
    says('<image name=[Image #1] path="/tmp/a>b.png">', "Look", "</image>"), says('<external_ide-context>\nmain.ts\n</external_ide-context>'),
    says(pasted), says("<project>\nmine\n</project>"),
  ].map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => "text" in entry && `${entry.type}: ${entry.text}`)).toEqual([
    'user: /goal All "slow" tests pass', "note: Goal paused", "user: /goal resume", `user: /goal ${long}`, "note: Goal cleared", "user: /review Look at the names", "user: /review", "note: changes against 'main'",
    ...Array(2).fill("user: Look for new issues, not in <instructions>x</instructions>."), `user: ${schedule}`, "user: Is a < b?", "user: Thanks\nBye", `user: ${asks}`, `user: ${asks}`, "user: Look",
    `user: ${pasted}`, "user: <project>\nmine\n</project>",
  ]);
});

it("reads a heartbeat that never ends at once", async () => {
  const file = join(folder, "open.jsonl"), from = performance.now();
  writeFileSync(file, `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `<heartbeat><instructions>${"\n".repeat(20_000)}</heartbeat>` }] } })}\n`);
  expect((await records.read(file))!.entries).toHaveLength(1);
  expect(performance.now() - from).toBeLessThan(2_000);
});

it("knows from a limit's words when it is over, by the clock of this PC", async () => {
  const at = new Date(2026, 11, 24, 22, 48, 18), ends = (error: object | null): string => `${JSON.stringify({ timestamp: at.toISOString(), type: "event_msg", payload: { type: "task_complete", error } })}\n`, file = join(folder, "limits.jsonl");
  const limit = (when: string): string => ends({ message: `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again ${when}.`, codex_error_info: "usage_limit_exceeded" });
  writeFileSync(file, [limit("at 10:58 PM"), ends({ message: "You've hit your usage limit. Try again at 10:58 PM.", codex_error_info: "usage_limit_exceeded" }), limit("at Dec 29th, 2026 1:54 PM"), limit("later"), ends({ message: "stream disconnected", codex_error_info: "other" }), ends(null)].join(""));
  expect((await records.read(file))!.entries.map((entry) => entry.type === "note" && entry.failed && entry.limit)).toEqual([...Array(2).fill({ opens: +new Date(2026, 11, 24, 22, 58) }), { opens: +new Date(2026, 11, 29, 13, 54) }, { opens: null }, undefined]);
});
