import { afterAll, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const lined = (type: string, payload: object, more = {}): string => `${JSON.stringify({ timestamp: "2026-12-25T01:00:00.000Z", type, payload, ...more })}\n`;
const item = (item: object): string => lined("event_msg", { type: "item_completed", item });
const standing = async (file: string): Promise<string[]> => (await records.work!(file, true)).tasks().map(({ id, title, state }) => `${id} ${title}: ${state}`);

it("tells which helpers run, and how each one ended", async () => {
  const file = join(folder, "helpers.jsonl"), then = (...more: string[]): Promise<string[]> => { appendFileSync(file, more.join("")); return standing(file); };
  const call = (name: string, id: string): string => lined("response_item", { type: "function_call", namespace: "collaboration", name, call_id: id, arguments: "{}" });
  const does = (kind: string, name: string, id = `${kind}-${name}`): string => item({ type: "SubAgentActivity", id, kind, agent_thread_id: `t-${name}`, agent_path: `/root/${name}`, model: null, reasoning_effort: null });
  const says = (name: string, words: string, type = "FINAL_ANSWER"): string => lined("response_item", { type: "agent_message", author: `/root/${name}`, recipient: "/root", content: [{ type: "input_text", text: `Message Type: ${type}\nTask name: /root\nSender: /root/${name}\nPayload:\n${words}` }] });
  writeFileSync(file, "");
  expect(await then(call("spawn_agent", "c1"), does("started", "tax", "c1"), call("spawn_agent", "c2"), does("started", "till", "c2"))).toEqual(["/root/till till: runs", "/root/tax tax: runs"]);
  // the older way to write the same down
  expect(await then(lined("event_msg", { type: "sub_agent_activity", event_id: "c3", kind: "started", agent_thread_id: "t-cart", agent_path: "/root/cart" }), does("completed", "tax"))).toEqual(["/root/cart cart: runs", "/root/till till: runs", "/root/tax tax: done"]);
  // what it sends on its way is no end, and a word to one that has ended sets it to no work
  expect(await then(says("till", "Agent errored: is what I look for", "MESSAGE"), call("send_message", "c4"), does("interacted", "tax", "c4"))).toEqual(["/root/cart cart: runs", "/root/till till: runs", "/root/tax tax: done"]);
  expect(await then(call("followup_task", "c5"), does("interacted", "tax", "c5"), says("till", "Agent errored: no more of it today\n\nThis agent's turn failed."), does("interrupted", "cart"))).toEqual(["/root/tax tax: runs", "/root/cart cart: cancelled", "/root/till till: failed"]);
  // its last answer comes some seconds after its end, and may be read only once it has more to do
  expect(await then(says("tax", "All of it adds up."))).toContain("/root/tax tax: runs");
});

it("tells it of helpers that have no path too", async () => {
  const [a, b, c] = ["a", "b", "c"].map((sign) => `01a2a564-3968-74e0-8e21-${sign.repeat(12)}`) as [string, string, string], file = join(folder, "older.jsonl");
  const does = (tool: string, states: Record<string, unknown>, prompt?: string): string => item({ type: "CollabAgentToolCall", tool, status: "completed", receiver_thread_ids: Object.keys(states), receiver_agents: Object.keys(states).map((thread_id) => ({ thread_id, agent_nickname: "Robie" })), agents_states: states, ...prompt !== undefined && { prompt } });
  const then = (...more: string[]): Promise<string[]> => { appendFileSync(file, more.join("")); return standing(file); };
  const told = (id: string, status: unknown): string => lined("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: `<subagent_notification>\n${JSON.stringify({ agent_path: id, status })}\n</subagent_notification>` }] });
  writeFileSync(file, "");
  expect(await then(does("spawn_agent", { [a]: "pending_init" }, "Read the tax\nand tell me"), does("spawn_agent", { [b]: "pending_init" }, ""), does("spawn_agent", {}, "One too many"), does("spawn_agent", { [c]: "pending_init" }, "Read the till"))).toEqual([`${c} Read the till: runs`, `${b} Robie: runs`, `${a} Read the tax: runs`]);
  expect(await then(does("wait", { [a]: { completed: "It adds up." } }), told(b, { errored: "no more today" }), does("close_agent", { [c]: "running" }))).toEqual([`${c} Read the till: cancelled`, `${b} Robie: failed`, `${a} Read the tax: done`]);
  // it says nothing of the end of more work for one
  expect(await then(does("close_agent", { [a]: { completed: "It adds up." } }), does("send_input", { [a]: { completed: "It adds up." } }, "Once more"))).toEqual([`${c} Read the till: cancelled`, `${b} Robie: failed`, `${a} Read the tax: done`]);
  expect((await records.read(file))!.entries).toEqual([]);
});

it("finds what a helper of the conversation says, without what it was given of that", async () => {
  const home = join(folder, "home"), sessions = join(home, "sessions"), at = (id: string): string => join(sessions, `rollout-2026-12-25T01-00-00-${id}.jsonl`);
  const [own, other, helper, gone] = ["a", "b", "c", "d"].map((sign) => `01a2a564-3968-74e0-8e21-${sign.repeat(12)}`) as [string, string, string, string];
  mkdirSync(sessions, { recursive: true });
  using list = new Database(join(home, "state_5.sqlite"));
  list.run("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, agent_path TEXT, created_at INTEGER)");
  expect(await records.helper!(at(own), "/root/tax")).toBeNull();
  list.run("CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY, status TEXT)");
  for (const [n, [id, path]] of Object.entries([[own, null], [other, null], [helper, "/root/tax"], [gone, "/root/till"]] as const)) list.run("INSERT INTO threads VALUES (?, ?, ?, ?)", [id!, at(id!), path!, Number(n)]);
  for (const id of [helper, gone]) list.run("INSERT INTO thread_spawn_edges VALUES (?, ?, 'open')", [own, id]);
  const says = (role: string, text: string, ordinal: number): string => lined("response_item", { type: "message", role, content: [{ type: "input_text", text }] }, { ordinal });
  const given = Array.from({ length: 60 }, (_, i) => says(i % 2 ? "assistant" : "user", `${i} ${"of the shop ".repeat(1000)}`, i + 1)), file = at(helper);
  writeFileSync(at(own), given.join(""));
  writeFileSync(file, [lined("session_meta", { id: helper, subagent_history_start_ordinal: 61 }, { ordinal: 0 }), ...given].join(""));
  expect([await records.helper!(at(own), "/root/tax"), await records.helper!(at(own), helper)]).toEqual([file, file]);
  expect([await records.helper!(at(own), "/root/till"), await records.helper!(at(other), "/root/tax"), await records.helper!(at(own), other), await records.helper!(at(own), "../x")]).toEqual([null, null, null, null]);
  // it has said nothing yet
  const { entries, before, after } = (await records.read(file))!;
  expect([entries, before]).toEqual([[], null]);
  appendFileSync(file, says("assistant", "The tax adds up.", 61));
  expect((await records.read(file, { after: after! }))!.entries).toMatchObject([{ text: "The tax adds up." }]);
  expect(await records.read(file, { files: true })).toMatchObject({ entries: [{ text: "The tax adds up." }], before: null });
  // all that was said stands in the conversation itself
  expect((await records.read(at(own)))!.entries).toHaveLength(60);
});
