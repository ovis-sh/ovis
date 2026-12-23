import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import type { Runtime } from "./runtime.ts";

it("shows the whole command of a dialog higher than its pane from the record, and offers no answer without it", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "questions-"));
  try {
    const dialog = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.356-approve-huge.txt"), "utf8");
    const asked = "Create seventy parts", said = "I create the seventy parts now.", command = Array.from({ length: 70 }, (_, at) => `touch part-${at}`).join(" && \\\n");
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, watched: none,
      state: async () => ({ agent: "claude", status: "blocked", mark: "1", since: 1 }),
      screen: async () => dialog,
      history: async () => `❯ ${asked}\n● ${said}\n${dialog}`,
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
  } finally { rmSync(home, { recursive: true, force: true }); }
});
