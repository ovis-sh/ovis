import { expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      kind: "herdr", read: none, type: none, open: none, watched: none, seen: none,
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
    writeFileSync(join(home, "projects/-shop/a.jsonl"), line("user", [{ type: "text", text: asked }]) + line("assistant", [{ type: "text", text: said }, { type: "tool_use", id: "1", name: "Bash", input: { command } }]));
    const read = await question();
    expect(read).toMatchObject({ text: "Do you want to proceed?", about: `command:\n${command}`, options: [{ id: "1", label: "Yes" }, {}, {}, {}] });
    expect(read.id).toBe(unread.id);

    // another command that begins the same: nobody can tell which one it asks for, so an answer to what was read is typed no more
    appendFileSync(join(home, "projects/-shop/a.jsonl"), line("assistant", [{ type: "tool_use", id: "2", name: "Bash", input: { command: `${command} && \\\nrm -r parts` } }]));
    expect(await question()).toEqual(unread);
    const chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
    expect(await talk.answer("a", { request: "1", question: read.id, options: ["1"], text: null })).toMatchObject({ result: "refused" });

    meanwhile = () => { screen = recorded("fetch"); };
    expect((await question()).text).toBe("Do you want to allow Claude to fetch this content?");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
