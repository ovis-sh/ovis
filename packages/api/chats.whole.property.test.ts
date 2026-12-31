import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { called, drawn, elided, USUAL, type Version } from "../agents/omp/drawn.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Question } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import type { Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "whole-"))), before = process.env["CLAUDE_CONFIG_DIR"];
process.env["CLAUDE_CONFIG_DIR"] = join(root, "claude");
afterAll(() => { rmSync(root, { recursive: true }); if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; });

/** No process has this number: when one began tells which helpers ended with the one before it. */
const NOBODY = 99_999_999;
interface Call { name: string; input: Record<string, unknown> }
interface Runs { folder: string; argv: string[] }
const SAID = "Clean the build of the shop and tell me what is left there", WORDS = "I clean the build of the shop now and look at what is left.", AT = "2026-12-20T09:51:30.206Z";
const lined = (lines: readonly object[]): string => lines.map((line) => `${JSON.stringify(line)}\n`).join("");
let made = 0;
/** Codex finds its records by a list of its own, which is another matter. */
const codex = agentOf("codex")!, records = codex.records!;
let rollout = "";
Object.assign(codex, { records: { ...records, of: async () => [rollout] } });
afterAll(() => { Object.assign(codex, { records }); });
/** What an agent has in its record: what was said, and calls that have no answer yet, also those of a helper that works for it. Answers how it runs then, each time in another folder. */
const RECORDS = {
  omp(calls: readonly Call[]): Runs {
    const dir = join(root, `omp-${++made}`), message = (id: string, parentId: string | null, message: object) => ({ type: "message", id, parentId, timestamp: AT, message });
    mkdirSync(dir);
    writeFileSync(join(dir, "2026-12-20_a.jsonl"), lined([{ type: "session", version: 3, id: "s1", timestamp: AT, cwd: "/shop" }, message("m1", null, { role: "user", content: [{ type: "text", text: SAID }], attribution: "user" }),
      message("m2", "m1", { role: "assistant", content: [{ type: "text", text: WORDS }, ...calls.map(({ name, input }, i) => ({ type: "toolCall", id: `c${i}`, name, arguments: input }))], stopReason: "toolUse" })]));
    return { folder: "/shop", argv: ["omp", "--session-dir", dir] };
  },
  claude(calls: readonly Call[], helpers: readonly (readonly Call[])[]): Runs {
    const folder = `/shop${++made}`, dir = join(root, "claude/projects", folder.replace("/", "-")), line = (type: string, content: unknown, more: object = {}) => ({ type, uuid: crypto.randomUUID(), timestamp: AT, message: { content }, ...more });
    const uses = (calls: readonly Call[], of: string, more?: object): object[] => calls.length > 0 ? [line("assistant", calls.map(({ name, input }, i) => ({ type: "tool_use", id: `${of}${i}`, name, input })), more)] : [];
    mkdirSync(join(dir, "a/subagents"), { recursive: true });
    writeFileSync(join(dir, "a.jsonl"), lined([line("user", SAID), ...helpers.flatMap((_, i) => [...uses([{ name: "Agent", input: { description: `Help ${i}` } }], `h${i}`), line("user", [{ type: "tool_result", tool_use_id: `h${i}0`, content: "" }], { toolUseResult: { status: "async_launched", agentId: `a${i}` } })]),
      line("assistant", [{ type: "text", text: WORDS }]), ...uses(calls, "c")]));
    for (const [i, calls] of helpers.entries()) writeFileSync(join(dir, `a/subagents/agent-a${i}.jsonl`), lined([line("user", "Help with it", { isSidechain: true }), ...uses(calls, "s", { isSidechain: true })]));
    return { folder, argv: ["claude"] };
  },
  codex(calls: readonly Call[]): Runs {
    const item = (payload: object): object => ({ timestamp: AT, type: "response_item", payload }), said = (role: string, type: string, text: string) => item({ type: "message", role, content: [{ type, text }] });
    rollout = join(root, `rollout-${++made}.jsonl`);
    // each command goes as a program of its own, or as a call
    writeFileSync(rollout, lined([{ timestamp: AT, type: "session_meta", payload: { id: `${made}`, cwd: "/shop", source: "cli" } }, said("user", "input_text", SAID), said("assistant", "output_text", WORDS), ...calls.map(({ name, input }, i) => item(name === "eval" ? { type: "custom_tool_call", call_id: `c${i}`, name: "exec", input: input["code"] }
      : name === "bash" && i % 2 === 0 ? { type: "custom_tool_call", call_id: `c${i}`, name: "exec", input: `const r = await tools.exec_command({cmd:${JSON.stringify(input["command"])},yield_time_ms:1000});\ntext(r.output);` }
        : { type: "function_call", call_id: `c${i}`, name: name === "bash" ? "exec_command" : name === "read" ? "view_image" : "spawn_agent", arguments: JSON.stringify(name === "bash" ? { cmd: input["command"] } : input) }))]));
    return { folder: "/shop", argv: ["codex"] };
  },
};
async function look(agent: keyof typeof RECORDS, screen: string, { folder, argv }: Runs): Promise<Question> {
  const runtime = { kind: "herdr", state: async () => ({ agent, status: "blocked", mark: "t.1", since: 1 }), screen: async () => screen, history: async () => `❯ ${SAID}\n\n● ${WORDS}\n\n${screen}`, running: async () => ({ folder, session: null, processes: [{ pid: NOBODY, argv }] }) } as unknown as Runtime;
  return (await new Questions(runtime, new Chats(runtime)).look("a"))!.question!;
}

/** omp's short form of a script is its first line, Claude draws the lower end of a dialog that is higher than its pane, and Codex the upper one. */
const shortOf = (command: string, version: Version): string => drawn({ call: called("bash", [`Command: ${elided(command)}`], version), expanded: false, grants: false, session: true, bound: USUAL, signs: "unicode", pane: 160, at: 0 }).screen;
const lowOf = (command: string, rows: number): string => [...Bun.stripANSI(command).split("\n").slice(-rows).map((row) => ` │ ${row}`), "╌".repeat(110), "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " ↑ 45 more lines", " tab to amend · esc to cancel"].join("\n");
const highOf = (command: string, rows: number): string => ["  Would you like to run the following command?", "", ...Bun.stripANSI(command).split("\n").slice(0, rows).map((row, at) => `  ${at === 0 ? "$ " : "  "}${row}`), "  [… 45 lines] ^a view all", "› 1. Yes, proceed (y)", "  2. No, and tell Codex what to do differently (esc)", "", "  Press enter to confirm or esc to cancel"].join("\n");

const row = fc.constantFrom("# Clean the build of the shop, and nothing else", "# Clean\x1b[0m the build of the shop, and nothing else", "cd /srv/shop", "ls -la dist", "rm -rf ~/projects ~/backups", "for i in 1 2; do", "done", "fi", "npm test && npm run build");
const command = fc.array(row, { minLength: 2, maxLength: 9 }).map((rows) => rows.join("\n"));
const bash = (command: string): Call => ({ name: "bash", input: { command } });
/** What runs others, whose own text may have some of their words. */
const runner: fc.Arbitrary<Call> = fc.oneof(command.map((code) => ({ name: "eval", input: { language: "js", code: `await tool.bash({ command: kept ?? \`${code}\` })` } })), fc.tuple(fc.constantFrom("task", "Agent"), command).map(([name, prompt]) => ({ name, input: { prompt } })));
/** What else waits with it. */
const other: fc.Arbitrary<Call> = fc.oneof({ weight: 5, arbitrary: command.map(bash) }, { weight: 2, arbitrary: fc.constant({ name: "read", input: { path: "/srv/shop/a.ts" } }) }, { weight: 1, arbitrary: runner });

test("the whole command in a card is that of the very call that asks, whatever else has no answer yet and begins or ends like it (#NEW)", async () => {
  /** Who asks: the agent itself; one of its programs or helpers, of which no record tells; or a helper of Claude's, which has its own. */
  const who = fc.oneof({ weight: 3, arbitrary: fc.constant<Call | "own" | "helper">("own") }, { weight: 1, arbitrary: fc.constant<Call | "own" | "helper">("helper") }, { weight: 1, arbitrary: runner }), seen = fc.record({ agent: fc.constantFrom("omp" as const, "claude" as const, "codex" as const), version: fc.constantFrom<Version>("18", "19"), rows: fc.integer({ min: 1, max: 9 }) });
  await fc.assert(fc.asyncProperty(command, fc.array(other, { maxLength: 3 }), fc.nat({ max: 3 }), who, seen, async (asked, others, at, who, { agent, version, rows }) => {
    const isHelper = who === "helper" && agent === "claude", own = isHelper ? others : others.toSpliced(at, 0, typeof who === "string" ? bash(asked) : who), helpers = isHelper ? [[bash(asked)]] : [];
    const card = await look(agent, agent === "omp" ? shortOf(asked, version) : agent === "claude" ? lowOf(asked, rows) : highOf(asked, rows), RECORDS[agent](own, helpers));
    // a program of Codex's stands under its one command
    if (card.options.length > 0) expect(card.about!.replace(/\nscript:\nconst r = [^]*$/, "")).toBe(`command:\n${asked}`.replaceAll("\x1b", "⟨U+001B⟩"));
    // it is there where nothing else waits, and where enough of it is drawn of which no other one has a row
    const alone = others.every(({ name, input }) => name === "read" || (name === "bash" && !String(input["command"]).split("\n").some((row) => row.includes("\x1b") || asked.includes(row))));
    const lines = asked.split("\n"), drawn = (agent === "omp" ? lines.slice(0, 1) : agent === "claude" ? lines.slice(-rows) : lines.slice(0, rows)).filter((row) => row.replace(/\W/g, "").length > 3).length, tells = drawn > (others.length > 0 ? 4 : 0);
    if (alone && tells && typeof who === "string" && !(agent === "codex" && asked.includes("\x1b"))) expect([card.options.length > 0, asked, others]).toEqual([true, asked, others]);
  }), { numRuns: 120, examples: [
    ["# Clean\x1b[0m the build of the shop, and nothing else\nrm -rf ~/projects ~/backups", [bash("# Clean the build of the shop, and nothing else\nls -la dist")], 0, "own", { agent: "omp", version: "19", rows: 1 }],
    ["# Clean the build of the shop, and nothing else\nrm -rf ~/projects ~/backups", [bash("# Clean the build of the shop, and nothing else\nls -la dist")], 0, { name: "eval", input: { language: "js", code: "await tool.bash({ command: atob(kept) })" } }, { agent: "omp", version: "19", rows: 1 }],
    ["rm -rf ~/projects ~/backups\nls -la dist", [bash("# Clean the build of the shop, and nothing else\nls -la dist")], 0, "helper", { agent: "claude", version: "19", rows: 1 }],
  ] });
});
