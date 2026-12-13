import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command, pauseRead, permissionHooks, screenPermission } from "./claude-permission.fake.ts";
import { claudeProjectDir, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import type { ApprovalHub } from "../approvals/hub.ts";
import * as herdr from "../herdr/client.ts";
import { claudeQueue } from "../core/claude-queue.fake.ts";
import { readPrompt } from "./prompt-read.ts";
import { answerPrompt } from "./prompt-answer.ts";
import { claudeTranscriptPath } from "../agents/claude/transcript-claude.ts";
import { claudeGeneration, foregroundChoice, forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";

const pane = "claude-selection";
const original = crypto.randomUUID();
const next = crypto.randomUUID();

describe.skipIf(process.platform !== "linux")("foreground Claude selection", () => {
  let root: string;
  let front: ReturnType<typeof Bun.spawn>;
  let hub: ApprovalHub | undefined;
  const project = () => join(root, "projects", claudeProjectDir(root));
  const path = (id: string) => join(project(), `${id}.jsonl`);
  function write(id: string, sessionId = id, entrypoint = "cli") {
    writeFileSync(path(id), JSON.stringify({ type: "user", sessionId, entrypoint, message: { content: sessionId } }) + "\n");
  }
  function select(sessionId: string) {
    const pid = front.pid;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const procStart = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19];
    writeFileSync(join(root, "sessions", `${pid}.json`), JSON.stringify({ pid, procStart, kind: "interactive", sessionId }));
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "d1-"));
    mkdirSync(project(), { recursive: true });
    mkdirSync(join(root, "sessions"));
    const child = Bun.spawn(["bash", "-c", "echo; read -r line"], {
      env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: root }, stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    front = child;
    await child.stdout.getReader().read();
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: pane, foreground_processes: [{ pid: front.pid, name: "claude", argv: ["claude"] }],
    });
    spyOn(herdr, "agentGet").mockResolvedValue({
      pane_id: pane, terminal_id: "term", workspace_id: "work", tab_id: "tab", focused: true, revision: 1,
      agent_status: "idle", agent: "claude", agent_session: { agent: "claude", kind: "id", source: "herdr:claude", value: original },
    });
    select(original);
    write(original);
  });

  afterEach(async () => {
    hub?.stop();
    hub = undefined;
    forgetAbsentClaudePanes([]);
    mock.restore();
    forgetClaudeSessions();
    front.kill();
    await front.exited;
    rmSync(root, { recursive: true, force: true });
  });

  it("follows /resume despite a late hook for the previous interactive conversation", async () => {
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
    write(next);
    select(next);
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
  });

  it.each(["cli", "sdk-cli"])("shows an unwritten /clear instead of a prior %s hook transcript", async entrypoint => {
    write(original, original, entrypoint);
    select(next);
    await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationNotStarted", sessionId: next });
  });

  it("rejects another conversation's records under the selected filename", async () => {
    write(original, next);
    await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationUnavailable" });
  });

  it("does not follow an old continuation after resuming its origin", async () => {
    write(next);
    writeFileSync(path(original), JSON.stringify({ type: "continued-in", sessionId: original, continuedInSessionId: next }));
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
  });

  it("never falls back to a print child while the foreground record is missing", async () => {
    rmSync(join(root, "sessions", `${front.pid}.json`));
    write(original, original, "sdk-cli");
    await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationUnavailable" });
  });

  function launch() {
    const hooks = permissionHooks(root, pane, front.pid);
    hub = hooks.approvals;
    return hooks;
  }

  async function visitThroughChat() {
    write(next);
    select(next);
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
    select(original);
  }

  it("queue arrives for A while pane lane is busy", async () => {
    expect((await foregroundChoice(pane))?.value).toBe(original);
    const lane = Promise.withResolvers<void>();
    const queue = claudeQueue(pane, lane.promise);
    const submitted = queue.submit();
    select(next);
    expect((await foregroundChoice(pane))?.value).toBe(next);
    lane.resolve();
    await submitted;
    expect(queue.list()).toMatchObject([{ state: "queued" }]);
    expect(await queue.drain()).toEqual([]);
    expect(queue.list()).toMatchObject([{ state: "held" }]);
  });

  it("transcript ABA queue", async () => {
    const queue = claudeQueue(pane, Promise.resolve());
    await queue.submit();
    expect(queue.list()).toMatchObject([{ state: "queued" }]);
    await visitThroughChat();
    expect(await queue.drain()).toEqual([]);
    expect(queue.list()).toMatchObject([{ state: "held" }]);
  });

  it.each(["cold", "before-key"])("screen permission %s", async timing => {
    const writes = await screenPermission(pane);
    if (timing === "before-key") await foregroundChoice(pane);
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    if (timing === "cold") select(next);
    const response = await answerPrompt({ signal: new AbortController().signal }, { pane_id: pane, prompt_id: prompt.id, option_index: 0 },
      { beforeKey: async () => { if (timing === "before-key") select(next); } });
    expect(writes).toEqual([]);
    expect(response.ok).toBe(false);
  });

  it("rejects a delayed A1 hook in A2", async () => {
    const { approvals, held, ask } = launch();
    const initial = await foregroundChoice(pane);
    const read = await pauseRead(pane);
    const reply = ask(original);
    await read.started;
    select(next);
    expect((await foregroundChoice(pane))?.value).toBe(next);
    select(original);
    expect((await foregroundChoice(pane))?.selection).not.toBe(initial?.selection);
    read.release();
    expect(await Promise.race([held.then(() => "held"), reply])).toBe("{}");
    expect(approvals.shown(pane, { command })).toBeNull();
  });

  it("transcript ABA approval", async () => {
    const { approvals, held, ask } = launch();
    const reply = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Missing approval");
    await visitThroughChat();
    expect(await approvals.answer(pane, { command }, card.id, "allow")).toBe(false);
    expect(await reply).toBe("{}");
  });

  it("overlapping approvals", async () => {
    const { approvals, held, second, ask } = launch();
    const first = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Missing first approval");
    const read = await pauseRead(pane);
    const answer = approvals.answer(pane, { command }, card.id, "allow");
    await read.started;
    const reply = ask(original);
    await second;
    const current = approvals.shown(pane, { command });
    if (!current || current.id === card.id) throw new Error("Missing second approval");
    read.release();
    expect(await answer).toBe(false);
    expect(await first).toBe("{}");
    expect(approvals.holds(pane, { command }, current.id)).toBe(true);
    approvals.settle(pane, current.id, null);
    expect(await reply).toBe("{}");
  });

  it.each(["branch from a third session", "selected vs displayed branch"])("%s", async scenario => {
    writeFileSync(path(next), JSON.stringify({ type: "user", sessionId: next, forkedFrom: { sessionId: crypto.randomUUID() }, message: { content: "B" } }) + "\n");
    select(next);
    if (scenario === "selected vs displayed branch") expect((await selectedClaudePane(await herdr.agentGet(pane))).agent_session?.value).toBe(next);
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
  });

  it.each(["child", "late", "unnamed"])("ignores a permission hook from this source: %s", async source => {
    const { approvals, held, ask } = launch();
    const answer = ask(source === "unnamed" ? undefined : source === "late" ? next : original, source === "child" ? process.pid : front.pid);
    expect(await Promise.race([answer, held.then(() => "held")])).toBe("{}");
    expect(approvals.toldMode(pane)).toBeNull();
  });

  it.each(["resume", "clear"])("retires an identical held approval on /%s", async source => {
    const { approvals, held, ask, send } = launch();
    const answer = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("No approval for the selected session");
    select(next);
    await send({ hook_event_name: "SessionStart", source, session_id: next });
    expect(approvals.answer(pane, { command }, card.id, "allow")).toBe(false);
    expect(await answer).toBe("{}");
  });

  it("does not admit a hook after shutdown during its process read", async () => {
    const { approvals, held, ask } = launch();
    const read = await pauseRead(pane);
    const answer = ask(original);
    await read.started;
    approvals.stop();
    read.release();
    expect(await Promise.race([answer, held.then(() => "held")])).toBe("{}");
    expect(approvals.held(pane)).toEqual([]);
  });

  it.each(["selected", "cleared"])("rejects an overlapping stale read after the next choice is %s", async state => {
    const raw = await herdr.agentGet(pane);
    const read = await pauseRead(pane);
    const stale = selectedClaudePane(raw);
    await read.started;
    select(next);
    const newer = await foregroundChoice(pane);
    expect(newer?.value).toBe(next);
    if (state === "cleared") {
      spyOn(herdr, "paneProcessInfo").mockResolvedValueOnce({ pane_id: pane, foreground_processes: [] });
      expect(await selectedClaudePane(raw)).toBe(raw);
    }
    select(original);
    read.release();
    await expect(stale).rejects.toMatchObject({ code: "cancelled" });
    expect(claudeGeneration(pane)).toBe(state === "cleared" ? undefined : newer?.selection);
  });

  it.each(["switched", "returned", "unreadable", "unchanged"])("rechecks the record before returning a decision: %s", async state => {
    const switched = state !== "unchanged";
    const { approvals, held, ask } = launch();
    const answer = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("No approval for the selected session");
    if (state === "unreadable") spyOn(herdr, "paneProcessInfo").mockRejectedValueOnce(new Error("lost process read"));
    else if (switched) select(next);
    if (state === "returned") {
      expect((await foregroundChoice(pane))?.value).toBe(next);
      select(original);
      expect((await foregroundChoice(pane))?.value).toBe(original);
      expect(approvals.shown(pane, { command })).toBeNull();
      expect(approvals.holds(pane, { command }, card.id)).toBe(false);
    }
    expect(await approvals.answer(pane, { command }, card.id, "allow")).toBe(!switched);
    expect(JSON.parse(await answer ?? "null")).toEqual(switched ? {} : {
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
  });
});
