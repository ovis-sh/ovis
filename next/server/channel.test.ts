import { appendFileSync, closeSync, constants, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Channel } from "./channel.ts";

const waitFor = async (read: () => unknown, wanted: (value: unknown) => boolean = Boolean): Promise<unknown> => {
  for (let at = 0; at < 100; at++) {
    const value = read();
    if (wanted(value)) return value;
    await Bun.sleep(5);
  }
  throw new Error("the channel did not change");
};

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), "ovis-collie-channel-"));
  appendFileSync(join(root, "out"), "");
  return root;
}

function readPipe(path: string): { read(): string; close(): void } {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  return {
    read() {
      const bytes = Buffer.alloc(64_000);
      try { return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, null)).toString(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EAGAIN") return ""; throw error; }
    },
    close() { closeSync(fd); },
  };
}

function fifo(path: string): void {
  const result = Bun.spawnSync(["mkfifo", path]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

describe("Collie Claude channel", () => {
  it("builds a stream-json command and does not start a process", () => {
    const root = folder();
    try {
      const command = Channel.start(root, "session-1");
      expect(command).toContain("claude -p --input-format stream-json --output-format stream-json");
      expect(command).toContain("--permission-mode default");
      expect(command).not.toContain("--permission-mode auto");
      expect(command).toContain("--resume session-1");
      expect(command).toContain(`${root}/in`);
      expect(command).toContain(`${root}/out`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("refuses a message until the FIFO has a reader", async () => {
    const root = folder(), channel = new Channel("pane", root);
    try {
      expect(await channel.message({ request: crypto.randomUUID(), conversation: null, text: "hello", files: [] })).toMatchObject({ result: "refused", why: "no_agent" });
      expect(channel.status).toBe("idle");
    } finally { channel.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("writes a user message and streams complete partial text", async () => {
    const root = folder();
    fifo(join(root, "in"));
    const pipe = readPipe(join(root, "in")), live: string[] = [], channel = new Channel("pane", root, (text) => { if (text !== undefined) live.push(text); });
    try {
      const request = crypto.randomUUID();
      expect(await channel.message({ request, conversation: null, text: "hello", files: ["/tmp/a.png"] })).toEqual({ result: "delivered" });
      expect(JSON.parse(pipe.read())).toMatchObject({ type: "user", message: { role: "user", content: "hello\n/tmp/a.png" } });
      appendFileSync(join(root, "out"), `${JSON.stringify({ type: "stream_event", session_id: "session-1", event: { type: "message_start" } })}\n`);
      await waitFor(() => channel.status, (value) => value === "working");
      appendFileSync(join(root, "out"), JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "half" } } }));
      await Bun.sleep(10);
      expect(live).toEqual([]);
      appendFileSync(join(root, "out"), "\n");
      await waitFor(() => live.at(-1), (value) => value === "half");
      appendFileSync(join(root, "out"), `${JSON.stringify({ type: "result", session_id: "session-1" })}\n`);
      await waitFor(() => channel.status, (value) => value === "idle");
      expect(channel.session).toBe("session-1");
    } finally { channel.close(); pipe.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("starts Claude only when the first message arrives", async () => {
    const root = folder();
    let started = 0, pipe: ReturnType<typeof readPipe> | undefined;
    const channel = new Channel("pane", root, () => {}, async () => {
      started += 1;
      fifo(join(root, "in"));
      pipe = readPipe(join(root, "in"));
      return true;
    });
    try {
      expect(started).toBe(0);
      expect(await channel.message({ request: crypto.randomUUID(), conversation: null, text: "first", files: [] })).toEqual({ result: "delivered" });
      expect(started).toBe(1);
      expect(JSON.parse(pipe!.read())).toMatchObject({ type: "user", message: { content: "first" } });
      expect(await channel.message({ request: crypto.randomUUID(), conversation: null, text: "second", files: [] })).toEqual({ result: "delivered" });
      expect(started).toBe(1);
    } finally { channel.close(); pipe?.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("can create its hidden pane on the first message", async () => {
    const root = folder();
    let started = 0, pipe: ReturnType<typeof readPipe> | undefined;
    const channel = new Channel(null, root, () => {}, async () => {
      started += 1;
      fifo(join(root, "in"));
      pipe = readPipe(join(root, "in"));
      return "pane-created";
    });
    try {
      expect(channel.pane).toBeNull();
      expect(await channel.message({ request: crypto.randomUUID(), conversation: null, text: "first", files: [] })).toEqual({ result: "delivered" });
      expect(channel.pane).toBe("pane-created");
      expect(started).toBe(1);
      expect(JSON.parse(pipe!.read())).toMatchObject({ type: "user", message: { content: "first" } });
    } finally { channel.close(); pipe?.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("turns permissions and questions into cards and sends their data answers", async () => {
    const root = folder();
    fifo(join(root, "in"));
    const pipe = readPipe(join(root, "in")), channel = new Channel("pane", root);
    try {
      appendFileSync(join(root, "out"), `${JSON.stringify({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", description: "Run a command", input: { command: "ls" } } })}\n`);
      const question = await waitFor(() => channel.question, Boolean) as { id: string; options: { id: string }[] };
      expect(question.options.map(({ id }) => id)).toEqual(["yes", "no"]);
      expect(await channel.answer({ request: crypto.randomUUID(), question: question.id, options: ["yes"], text: null })).toEqual({ result: "delivered" });
      expect(JSON.parse(pipe.read())).toMatchObject({ type: "control_response", response: { request_id: "r1", response: { behavior: "allow" } } });
      appendFileSync(join(root, "out"), `${JSON.stringify({ type: "control_request", request_id: "r2", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Which?", options: [{ label: "One", description: "first" }, { label: "Two" }] }] } } })}\n`);
      const next = await waitFor(() => channel.question, (value) => Boolean(value && (value as { id: string }).id.startsWith("r2"))) as { id: string };
      expect(await channel.answer({ request: crypto.randomUUID(), question: next.id, options: ["2"], text: null })).toEqual({ result: "delivered" });
      expect(JSON.parse(pipe.read())).toMatchObject({ type: "control_response", response: { request_id: "r2", response: { behavior: "allow", updatedInput: { answers: { "Which?": "Two" } } } } });
    } finally { channel.close(); pipe.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("interrupts through the same channel and rereads output after restart", async () => {
    const root = folder();
    fifo(join(root, "in"));
    const pipe = readPipe(join(root, "in")), first = new Channel("pane", root);
    try {
      appendFileSync(join(root, "out"), `${JSON.stringify({ type: "result", session_id: "session-2" })}\n`);
      await waitFor(() => first.session, (value) => value === "session-2");
      first.close();
      const second = new Channel("pane", root);
      expect(second.session).toBe("session-2");
      expect(await second.stop()).toEqual({ result: "delivered" });
      expect(JSON.parse(pipe.read())).toMatchObject({ type: "control_request", request: { subtype: "interrupt" } });
      second.close();
    } finally { pipe.close(); rmSync(root, { recursive: true, force: true }); }
  });
});
