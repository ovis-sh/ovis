import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import { type Did, didOf, kindOf, pathsOf } from "./did.ts";

type Tool = Extract<Entry, { type: "tool" }>;
const step = (name: string, summary = name): Tool => ({ type: "tool", id: summary, at: 1, name, summary, ok: true, detail: true });
/** Only what there was of each. */
const did = (...steps: (readonly [string, string?])[]): Partial<Did> => Object.fromEntries(Object.entries(didOf(steps.map(([name, summary]) => step(name, summary)))).filter(([, what]) => what));

it("knows by its own name what sort of work a tool does", () => {
  const all = {
    edit: ["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "write_file", "search_replace", "edit_file"], read: ["Read", "read_file", "view_file", "view_image", "mcp__shell-tools__read_file"],
    search: ["Grep", "Glob", "LS", "ls", "list_dir", "find", "search_files", "codebase_search"], web: ["WebSearch", "WebFetch", "web_search", "search_web", "read_url_content", "fetch"],
    command: ["Bash", "exec_command", "exec", "run_command", "terminal", "write_stdin", "wait", "BashOutput", "mcp__files__run_command"],
    plan: ["TodoWrite", "todowrite", "update_plan", "TaskCreate", "TaskUpdate", "TaskList"], ask: ["AskUserQuestion", "ask_user_question", "ask_question", "question", "request_user_input"],
    other: ["Task", "Agent", "Skill", "ToolSearch", "KillShell", "TaskStop", "mcp__brave__navigate_page", "mcp__shop__list_orders", "mcp__wiki__ask_question"],
  };
  for (const [kind, names] of Object.entries(all)) expect(names.map((name) => [name, kindOf(name)])).toEqual(names.map((name) => [name, kind]));
});

it("counts files and not how often they were read or changed", () => {
  expect(did(["Edit", "/shop/src/a.ts"], ["Edit", "/shop/src/a.ts"], ["Edit", "/shop/src/b.ts"], ["Read", "/shop/src/a.ts"], ["Read", "/shop/README.md"], ["Read", "README.md"])).toEqual({ edited: 2, read: 1 + 1 });
  // the same name in two folders are two files, and a patch names all of its files at once
  expect(did(["apply_patch", "api/index.ts, web/index.ts, a.ts"], ["apply_patch", "a.ts"])).toEqual({ edited: 3 });
  // whoever looks for something reads no file, and nobody knows how many a listed folder has
  expect(did(["Grep", "src/a.ts"], ["Glob", "src/**/*.ts"], ["LS", "/shop/src"], ["WebSearch", "bun test"], ["WebFetch", "https://example.com/a.ts"])).toEqual({ searched: 3, looked: 2 });
});

it("does not count a file that could not be read or changed, but a command that failed, for that ran", () => {
  const failed = (name: string, summary: string): Tool => ({ ...step(name, summary), ok: false });
  expect(didOf([failed("Edit", "/shop/a.ts"), step("Read", "/shop/a.ts"), failed("Read", "/shop/b.ts"), failed("Bash", "bun test")])).toMatchObject({ edited: 0, read: 1, ran: 1, others: 0 });
  expect(didOf([failed("Edit", "/shop/a.ts"), step("Edit", "/shop/a.ts")])).toMatchObject({ edited: 1, read: 0 });
});

it("counts a command once, however often its agent waits for it", () => {
  expect(did(["exec_command", "bun test"], ["write_stdin"], ["write_stdin"], ["exec_command", "ls"])).toEqual({ ran: 2 });
  expect(did(["write_stdin"], ["write_stdin"])).toEqual({ ran: 1 });
});

it("tells of the others the one name they have, that of the server where somebody brought them along", () => {
  expect(did(["Skill"], ["Skill"])).toEqual({ others: 2, called: "Skill" });
  expect(did(["mcp__brave__navigate_page"], ["mcp__brave__click", "e12"])).toEqual({ others: 2, called: "brave" });
  expect(did(["Skill"], ["Monitor"])).toEqual({ others: 2 });
  // what it read is no file that one could count
  expect(did(["mcp__shop__read_order", "42"], ["Read", "/shop/a.ts"])).toEqual({ read: 1, others: 1, called: "shop" });
  expect(did(["TaskUpdate"], ["TaskUpdate"], ["AskUserQuestion", "Which store?"])).toEqual({ asked: 1, planned: true });
});

it("finds the files of a step, and none in what it looks for", () => {
  expect([step("Read", "/shop/Makefile"), step("Write", "결제 메모.md"), step("list_dir", "/shop/src"), step("apply_patch", "src/a.ts, src/b.ts"), step("Edit", "/shop/a, b.ts"), step("mcp__fs__read_file", "src/a.ts")].map(pathsOf))
    .toEqual([["/shop/Makefile"], ["결제 메모.md"], ["/shop/src"], ["src/a.ts", "src/b.ts"], ["/shop/a, b.ts"], ["src/a.ts"]]);
  expect([step("Grep", "src/a.ts"), step("apply_patch"), step("Read", "https://example.com/a.ts"), step("mcp__shop__read_order", "a/b"), step("Bash", "cat a.ts")].flatMap(pathsOf)).toEqual([]);
});
