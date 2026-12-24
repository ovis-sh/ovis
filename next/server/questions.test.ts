import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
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
    expect(await question()).toEqual(unread);
    const chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
    const answer = (request: string, question: string) => talk.answer("a", { request, question, options: ["1"], text: null });
    expect(await answer("1", read.id)).toEqual({ request: "1", result: "gone", now: unread });
    expect(await answer("2", unread.id)).toEqual({ request: "2", result: "refused", why: "failed" });

    meanwhile = () => { screen = recorded("fetch"); };
    expect((await question()).text).toBe("Do you want to allow Claude to fetch this content?");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("knows a question again once the runtime says that its agent waits, and takes the same dialog asked later for another", async () => {
  const dialog = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.356-approve-fetch.txt"), "utf8"), none = (): never => { throw new Error("Only looks"); };
  let [status, mark, screen] = ["working" as "working" | "blocked", "1", dialog];
  const runtime: Runtime = {
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "claude", status, mark, since: null }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime));
  const id = async (...now: [typeof status, string, string]): Promise<string | undefined> => { [status, mark, screen] = now; return (await questions.look("a"))?.question?.id; };
  const first = await id("working", "1", dialog);
  expect(first).toBeString();
  expect(await id("blocked", "2", dialog)).toBe(first);
  // answered at the PC and asked again between two looks, and once more with a look between
  const second = await id("blocked", "4", dialog);
  expect(second).not.toBe(first);
  expect(await id("working", "5", "")).toBeUndefined();
  const third = await id("working", "5", dialog);
  expect([first, second]).not.toContain(third);
  expect(await id("blocked", "6", dialog)).toBe(third);
});
