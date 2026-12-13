import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driverApprovals } from "../agents/agent-driver.ts";
import { claudeProjectDir, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import { ApprovalHub } from "../approvals/hub.ts";
import { relay } from "../approvals/relay.ts";
import * as herdr from "../herdr/client.ts";
import { claudeTranscriptPath } from "../agents/claude/transcript-claude.ts";
import { claudeGeneration, foregroundChoice, forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";

const pane = "claude-selection";
const original = crypto.randomUUID();
const next = crypto.randomUUID();
const command = "echo selected";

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
    const dir = join(root, "h");
    const held = Promise.withResolvers<void>();
    const approvals = new ApprovalHub(dir, driverApprovals, { onHeld: () => held.resolve() });
    hub = approvals;
    approvals.launchArgs("claude", pane, [], "2.1.330");
    const file = readdirSync(dir).find(name => name.endsWith(".key"));
    if (!file) throw new Error("Claude launch did not install its hook");
    const key = readFileSync(join(dir, file), "utf8");
    const send = (event: object, pid = front.pid) => relay(approvals.address, key, JSON.stringify(event), pid);
    const ask = (session_id: string | undefined, pid = front.pid) => send({
      session_id, permission_mode: "default", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command },
    }, pid);
    return { approvals, held: held.promise, ask, send };
  }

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
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const info = await herdr.paneProcessInfo(pane);
    spyOn(herdr, "paneProcessInfo").mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return info;
    });
    const answer = ask(original);
    await started.promise;
    approvals.stop();
    release.resolve();
    expect(await Promise.race([answer, held.then(() => "held")])).toBe("{}");
    expect(approvals.held(pane)).toEqual([]);
  });

  it.each(["selected", "cleared"])("rejects an overlapping stale read after the next choice is %s", async state => {
    const raw = await herdr.agentGet(pane);
    const info = await herdr.paneProcessInfo(pane);
    const release = Promise.withResolvers<void>();
    spyOn(herdr, "paneProcessInfo").mockImplementationOnce(async () => {
      await release.promise;
      return info;
    });
    const stale = selectedClaudePane(raw);
    select(next);
    const newer = await foregroundChoice(pane);
    expect(newer?.value).toBe(next);
    if (state === "cleared") {
      spyOn(herdr, "paneProcessInfo").mockResolvedValueOnce({ pane_id: pane, foreground_processes: [] });
      expect(await selectedClaudePane(raw)).toBe(raw);
    }
    select(original);
    release.resolve();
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
