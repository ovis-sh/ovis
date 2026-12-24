import { expect, it, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime, State } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

it("shows the whole command of a dialog higher than its pane from the record, offers no answer without it, and sees another that comes up meanwhile", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "questions-"));
  try {
    const recorded = (name: string): string => readFileSync(join(import.meta.dir, `../agents/claude/recordings/2.1.356-approve-${name}.txt`), "utf8");
    const dialog = recorded("huge");
    let screen = dialog, meanwhile = (): void => {};
    const asked = "Create seventy parts", said = "I create the seventy parts now.", command = Array.from({ length: 70 }, (_, at) => `touch part-${at}`).join(" && \\\n");
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none,
      state: async () => ({ agent: "claude", status: "blocked", mark: "1", since: 1 }),
      screen: async () => screen,
      history: async () => { meanwhile(); return `❯ ${asked}\n● ${said}\n${dialog}`; },
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    };
    const question = async () => (await new Questions(runtime, new Chats(runtime)).look("a"))!.question!;
    const unread = await question();
    expect(unread).toMatchObject({ text: "", about: null, options: [], write: false });

    const line = (type: string, content: object[]): string => `${JSON.stringify({ type, uuid: crypto.randomUUID(), message: { content } })}\n`;
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const calls = (...commands: string[]): void => writeFileSync(join(home, "projects/-shop/a.jsonl"), line("user", [{ type: "text", text: asked }])
      + line("assistant", [{ type: "text", text: said }, ...commands.map((command, at) => ({ type: "tool_use", id: `${at}`, name: "Bash", input: { command } }))]));
    calls(command);
    const read = await question();
    expect(read).toMatchObject({ text: "Do you want to proceed?", about: `command:\n${command}`, options: [{ id: "1", label: "Yes" }, {}, {}, {}] });

    // an answer to the one that was read goes to no other that begins the same, and where both wait nobody can tell which one it asks for
    const other = `${command} && \\\nrm -r parts`;
    calls(other);
    expect((await question()).id).not.toBe(read.id);
    calls(command, other);
    // the same question, on a screen that came anew
    expect(await question()).toEqual({ ...unread, screen: { id: expect.any(String), text: unread.screen!.text } });
    const chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
    const answer = (request: string, question: string) => talk.answer("a", { request, question, options: ["1"], text: null });
    expect(await answer("1", read.id)).toMatchObject({ request: "1", result: "gone", now: { id: unread.id, options: [] } });
    expect(await answer("2", unread.id)).toEqual({ request: "2", result: "refused", why: "failed" });

    meanwhile = () => { screen = recorded("fetch"); };
    expect((await question()).text).toBe("Do you want to allow Claude to fetch this content?");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("keeps a question the same one while a runtime that does not know the dialog changes its mind about the agent, and only then", async () => {
  const hooks = readFileSync(join(import.meta.dir, "../agents/codex/recordings/0.179.0-hooks.ansi"), "utf8");
  const none = (): never => { throw new Error("Only looks"); };
  let status: State["status"] = "unknown", terminal = "a", changes = 1, screen = hooks;
  const typed: Input[] = [];
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    type: async (_, input) => { typed.push(input); screen = "› "; },
    state: async () => ({ agent: "codex", status, mark: `${terminal}.${changes}`, since: null }),
    screen: async () => screen,
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const id = async (now: State["status"]) => { status = now; changes++; return (await questions.look("a"))!.question?.id; };
  const answer = (question: string) => talk.answer("a", { request: crypto.randomUUID(), question, options: ["1"], text: null });
  try {
    let last = (await id("unknown"))!;
    expect(last).toBeString();
    expect(await id("idle")).toBe(last);
    expect(await id("unknown")).toBe(last);

    /** The like of it asked anew: an answer to the one before goes nowhere. */
    const another = async (now: State["status"], case_: string) => {
      const next = (await id(now))!;
      expect(next, case_).toBeString();
      expect(next, case_).not.toBe(last);
      expect((await answer(last)).result, case_).toBe("gone");
      last = next;
    };
    for (const now of ["working", "idle", "blocked", "idle", "done", "idle"] as const) await another(now, now);
    terminal = "b";
    await another("idle", "in another terminal");
    screen = "› ";
    expect(await id("idle")).toBeUndefined();
    screen = hooks;
    await another("idle", "after a look without one");
    expect(typed).toEqual([]);

    // herdr changes its mind between the card and the answer
    status = "unknown"; changes++;
    expect((await answer(last)).result).toBe("delivered");
    expect(typed).toEqual([{ key: "enter" }]);

    screen = hooks;
    last = (await id("idle"))!;
    setSystemTime(Date.now() + 5_000);
    await another("idle", "after nobody looked for a while");
  } finally { setSystemTime(); }
});

it("knows a question again once the runtime says that its agent waits, and takes the like of it asked later for another", async () => {
  const dialog = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.356-approve-fetch.txt"), "utf8"), none = (): never => { throw new Error("Only looks"); };
  let [status, changes, screen] = ["working" as State["status"], 1, dialog];
  const runtime: Runtime = {
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "claude", status, mark: `a.${changes >> 1}.${changes}`, since: null }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime));
  const id = async (...now: [State["status"], number, string]): Promise<string | undefined> => { [status, changes, screen] = now; return (await questions.look("a"))?.question?.id; };
  const first = await id("working", 1, dialog);
  expect(first).toBeString();
  expect(await id("blocked", 2, dialog)).toBe(first);
  // answered at the PC and asked again between two looks, and once more with a look between
  const second = await id("blocked", 4, dialog);
  expect(second).not.toBe(first);
  expect(await id("working", 5, "")).toBeUndefined();
  const third = await id("working", 5, dialog);
  expect([first, second]).not.toContain(third);
  expect(await id("blocked", 6, dialog)).toBe(third);
  const fourth = await id("unknown", 7, dialog);
  expect(await id("blocked", 8, dialog)).toBe(fourth);
});

it("shows the screen of a dialog that it cannot read, and types only the key or the words that somebody chose, while that very screen stands there", async () => {
  const none = (): never => { throw new Error("Only looks and types"); };
  const dialog = (at: number, seconds: number, own = ""): string => ["╭──────────────╮", "│ Which database?   │", ...["Postgres", "SQLite"].map((name, i) => `│ ${i === at ? "❯" : " "} ${i + 1}. ${name} │`), `│ > ${own} │`, "│ │", "│ │", "╰──────────────╯", ` ⠏ Waiting for you... (${seconds}s)`].join("\n");
  let at = 0, own = "", seconds = 1, changes = 1, status: State["status"] = "blocked";
  const typed: Input[] = [];
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "qwen", status, mark: `a.${changes}`, since: null }), screen: async () => dialog(at, seconds++, own),
    type: async (_, input) => { typed.push(input); if ("key" in input && input.key === "down") at++; if ("text" in input) own = input.text; if ("key" in input && input.key === "enter") { status = "working"; changes++; } },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const look = async () => (await questions.look("a"))!.question!;
  const first = await look();
  expect(first).toMatchObject({ text: "", about: null, options: [], write: false, screen: { text: "Which database?\n❯ 1. Postgres\n  2. SQLite\n>\n\n⠏ Waiting for you... (1s)" } });
  // what runs on by itself is no other screen
  expect(await look()).toEqual(first);
  const answer = async (options: string[], text: string | null, screen = first.screen!.id, question = first.id) => (await talk.answer("a", { request: crypto.randomUUID(), question, options, text, screen })).result;
  // no other key than those that a dialog wants, and none for another question
  expect([await answer(["ctrl+c"], null), await answer([], null), await answer(["down"], null, first.screen!.id, "another")]).toEqual(["refused", "refused", "gone"]);
  expect(typed.splice(0)).toEqual([]);
  expect(await answer(["down"], null)).toBe("delivered");
  // Enter was chosen for the screen before that
  expect(await answer(["enter"], null)).toBe("gone");
  const second = await look();
  expect([second.id, second.screen!.id === first.screen!.id]).toEqual([first.id, false]);
  expect(await answer([], "a big one", second.screen!.id)).toBe("delivered");
  expect(await answer(["enter"], null, (await look()).screen!.id)).toBe("delivered");
  expect(typed).toEqual([{ key: "down" }, { text: "a big one" }, { key: "enter" }]);
});

it("gives the keys of a page that a person opened, though herdr calls its agent at rest, and none while the agent works", async () => {
  const recorded = (name: string): string => readFileSync(join(import.meta.dir, `../agents/${name}.ansi`), "utf8"), none = (): never => { throw new Error("Only looks and types"); };
  for (const [agent, page, line] of [["claude", "claude/recordings/2.1.354-resume", "claude/recordings/2.1.357-light-tip"], ["codex", "codex/recordings/0.179.0-resume", "codex/recordings/0.179.0-input-idle"]] as const) {
    let screen = recorded(page), status: State["status"] = "idle", changes = 1;
    const typed: Input[] = [], runtime: Runtime = {
      kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
      state: async () => ({ agent, status, mark: `a.${changes}`, since: null }), screen: async () => screen,
      type: async (_, input) => { typed.push(input); screen = recorded(line); },
    };
    const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
    const now = async () => (await questions.look("a"))!.question, first = (await now())!;
    expect(first).toMatchObject({ text: "", options: [], write: false, screen: { text: expect.stringMatching(/\besc (?:to )?(?:close|exit)/) } });
    [status, changes] = ["unknown", 2];
    expect(await now()).toEqual(first);
    // it may be drawing a dialog that can be read
    [status, changes] = ["working", 3];
    expect(await now()).toBeNull();
    [status, changes] = ["idle", 4];
    const { id, screen: shown } = (await now())!;
    expect(await talk.message("a", { request: "1", conversation: null, text: "Go on", files: [] })).toEqual({ request: "1", result: "refused", why: "question" });
    expect(typed).toEqual([]);
    expect((await talk.answer("a", { request: "2", question: id, options: ["esc"], text: null, screen: shown!.id })).result).toBe("delivered");
    expect([typed, await now()]).toEqual([[{ key: "esc" }], null]);
  }
});

it("takes a screen for another one whenever something changed in it, though that is a number or only a colour, and once a key went in", async () => {
  const none = (): never => { throw new Error("Only looks"); };
  let screen = "", mark = "1";
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none, type: none,
    state: async () => ({ agent: "copilot", status: "blocked", mark, since: null }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime)), look = async (shows: string) => { screen = shows; return (await questions.look("a"))!.question!.screen!; };
  const buttons = (on: number): string => `\x1b[48;5;8m rm -rf build \x1b[0m\n${["Once", "Always", "Never"].map((name, i) => `\x1b[48;5;${i === on ? 4 : 8}m ${name} `).join("")}\x1b[0m`;
  const shown = [await look("Prune what is older than 1h?"), await look("Prune what is older than 720h?"), await look(buttons(0)), await look(buttons(1))];
  expect(shown.map(({ text }) => text)).toEqual(["Prune what is older than 1h?", "Prune what is older than 720h?", " rm -rf build\n▸Once  Always  Never", "rm -rf build\nOnce ▸Always  Never"]);
  // two that look the same: asked anew, after a key, and after another one in between
  shown.push(await look(buttons(0)));
  mark = "2";
  shown.push(await look(buttons(0)));
  questions.keyed("a");
  shown.push(await look(buttons(0)));
  expect(new Set(shown.map(({ id }) => id)).size).toBe(7);
  expect(await look(buttons(0))).toEqual(shown.at(-1)!);
  // a clock in it goes on, and no further than time does
  const waits = (row: string): string => `◆ Waiting on answers for Which day? ${row} [stop]\n❓ Which day? (${row.trim()})\n1 (●) Monday`;
  const clock = await look(waits("     0.9s ⇣30"));
  expect(await look(waits("    2.4s ⇣1.2k"))).toEqual(clock);
  expect((await look(waits("  1m 30s ⇣1.2k"))).id).not.toBe(clock.id);
  // a dot blinks before what an agent does, but in a menu a star is what is chosen
  const same = async (one: string, other: string): Promise<boolean> => (await look(one)).id === (await look(other)).id;
  expect([await same("● Run the tests\n  ⎿  $ make", "  Run the tests\n  ⎿  $ make"), await same("• Working (2s • esc)\n1. Yes", "◦ Working (3s • esc)\n1. Yes"), await same("✢ Baking… (4s · ↓ 9 tokens)\n1. Yes", "✳ Baking… (5s · ↓ 21 tokens)\n1. Yes")]).toEqual([true, true, true]);
  expect([await same("* Delete all…\n· Cancel…", "· Delete all…\n* Cancel…"), await same("● Cart\n  Search", "  Cart\n● Search")]).toEqual([false, false]);
});
