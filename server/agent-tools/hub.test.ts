import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import * as herdr from "../herdr/client.ts";
import * as prompts from "../prompt.ts";
import * as conversation from "../conversation.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_FACE, harnessToolSetting, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import { AcpChildren, AcpUnavailable, type AcpStart } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import { PreferenceStore } from "../preferences.ts";
import { AgentToolHub } from "./hub.ts";
import { CrossPcCards } from "./cards.ts";

let dir: string, hub: AgentToolHub, token: string;
let setting: HarnessToolSetting;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ath-"));
  setting = harnessToolSetting(new PreferenceStore(dir).get().settings.agentHarnessTool);
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")) });
  const key = hub.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8");
  hub.listen();
});
afterEach(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); });
const fap = (verb: string, args: object = {}, credential = token) =>
  lineCall(hub.address, { id: 1, contract: FAP_FACE, token: credential, verb, args }, 2000);
const start = () => { setting = { level: "start", depth: 1, harnesses: ["gjc"] }; };

it("speaks native fap only and rejects legacy contracts and verbs", async () => {
  start();
  expect(await fap("scope")).toEqual({
    kind: "ok",
    calls: ["harnesses", "devices", "thread_list", "thread_read", "sessions", "thread_create", "thread_send", "thread_rename", "request_answer",
      "thread_interrupt", "thread_close", "models", "thread_set_model", "thread_set_reasoning"],
    stream: ["events"],
  });
  for (const contract of ["fap/1", "ovis-harness/0", "ovis-harness/9"]) {
    expect(await lineCall(hub.address, { id: 1, contract, token, verb: "scope", args: {} }, 2000))
      .toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { ovis_code: "unknown_contract" } } });
  }
  for (const verb of ["start", "open", "stop", "send", "wait", "result"]) {
    expect(await fap(verb, { harness: "gjc" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { op: verb } } });
  }
});

it("thread_send takes a message, content, or answer, never a combination, and idempotency_key does not apply to an answer", async () => {
  start();
  for (const args of [
    { thread: "t9" },
    { thread: "t9", message: "x", answer: { question_id: "q" } },
    { thread: "t9", answer: { question_id: "q" }, idempotency_key: "k" },
    { thread: "t9", answer: { question_id: "q", choice: "1" } },
    { thread: "t9", answer: { question_id: "q", other: 1 } },
  ]) {
    expect(await fap("thread_send", args)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
  }
  expect(await fap("thread_send", { thread: "t9", answer: { question_id: "q", choices: [0, 2] } }))
    .toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
  expect(await fap("thread_read", { thread: "t9", what: "screen", turn: "t9.1" }))
    .toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { ovis_code: "bad_request" } } });
});

it("says unsupported, not unavailable, for a wire or place this child cannot have", async () => {
  start();
  // what this PC has installed does not decide it: gjc has an ACP launch here, and no agent a terminal program
  hub.close();
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), resolve: () => ({ argv: ["/bin/true"] }), which: () => null });
  hub.listen();
  expect(await fap("thread_create", { harness: "gjc", wire: "terminal" })).toMatchObject({ kind: "error", error: { code: "unsupported" } });
  // an agent that runs everything unasked has no mode that asks: not even read-only is a preset its ACP wire holds
  setting = { level: "start", depth: 1, harnesses: ["prime-agent"] };
  expect(await fap("thread_create", { harness: "prime-agent", wire: "acp", permission_preset: "read-only" }))
    .toMatchObject({ kind: "error", error: { code: "unsupported", message: expect.stringContaining("holds no permission preset") } });
  setting = { level: "start", depth: 1, harnesses: ["gjc"] };
  expect(await fap("thread_create", { harness: "gjc", place: { workspace: "w1" } })).toMatchObject({ kind: "error", error: { code: "unsupported" } });
  expect(await fap("thread_create", { harness: "gjc", place: { in: "elsewhere" } })).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
  expect(await fap("thread_create", { harness: "gjc", place: { in: "parent", workspace: "w1" } })).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
});

it("every agent caller where a person ticked Antigravity reaches its launch: its own run, a lead, another PC's agent", async () => {
  hub.close();
  setting = { level: "start", depth: 1, harnesses: ["agy"], lead: true };
  const detector = { state: async () => ({ installed: true, version: "1.5.16" }), pathProblem: () => null } as never;
  // a launch that exits at once: each call gets past the grant and fails only at the start itself
  const launched: string[] = [];
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), resolve: kind => { launched.push(kind); return { argv: ["/bin/true"] }; }, which: () => null, detector });
  hub.listen();
  // agy's program on PATH, whatever this PC has installed: the listing resolves its ACP launch there
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = bin;
  const listed = await fap("harnesses").finally(() => { process.env.PATH = path; }) as Record<string, any>;
  expect(listed.harnesses.find((h: Record<string, any>) => h.id === "agy")).toMatchObject({ available: true, ovis: { tier: "A" } });
  const reached = async (reply: Promise<unknown>) => {
    const before = launched.length;
    expect(await reply).toMatchObject({ kind: "error", error: { code: "harness_unavailable", details: { ovis_code: "start_failed" } } });
    expect(launched.slice(before)).toContain("agy");
  };
  await reached(fap("thread_create", { harness: "agy", prompt: "x", cwd: dir }));
  const peer = { contract: FAP_FACE, caller: { run: "r1" }, verb: "thread_create", args: { harness: "agy", prompt: "x", cwd: dir } };
  await reached(hub.device(peer, { id: "a1b2c3d4e5f60718", role: "drive" }, new AbortController().signal));
});

it("a view policy refuses create and owner reads, and interrupt and close still need a child", async () => {
  setting = { level: "view", depth: 1, harnesses: ["gjc"] };
  expect(await fap("thread_create", { harness: "gjc" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_read", { thread: "t9", what: "state", wait_ms: 1000 })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_interrupt", { thread: "t9" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
  expect(await fap("thread_close", { thread: "t9" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
  expect(await fap("scope")).toEqual({ kind: "ok", calls: ["harnesses", "devices", "thread_list", "thread_read", "sessions"] });
});

it("the MCP relay lists and answers only native FAP calls and rejects legacy agent_* aliases", async () => {
  start();
  const relay = Bun.spawn([process.execPath, join(import.meta.dir, "mcp.ts"), "--socket", hub.address, "--token-file", join(dir, "agent-tools-token")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const key = hub.runs.verify(token);
  if (!key) throw new Error("missing run");
  await Bun.write(join(dir, "agent-tools-token"), token);
  const calls = [["agent_stop", { session: "t9" }], ["agent_close", { session: "t9" }], ["thread_close", { thread: "t9" }], ["thread_retract", { thread: "t9", turn_id: "c9.q1" }]] as const;
  relay.stdin.write([{ jsonrpc: "2.0", id: 1, method: "tools/list" }, ...calls.map(([name, args], at) => ({ jsonrpc: "2.0", id: at + 2, method: "tools/call", params: { name, arguments: args } }))].map(m => `${JSON.stringify(m)}\n`).join(""));
  relay.stdin.end();
  const replies = (await new Response(relay.stdout).text()).trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  expect(await relay.exited).toBe(0);
  expect(replies[0].result.tools.map((tool: { name: string }) => tool.name)).toEqual(["harnesses", "devices", "thread_list", "thread_read", "sessions", "thread_create", "thread_send", "thread_rename", "request_answer",
    "thread_interrupt", "thread_close", "models", "thread_set_model", "thread_set_reasoning"]);
  expect(replies[1].result).toMatchObject({ isError: true, structuredContent: { kind: "error", error: { code: "unsupported", details: { op: "agent_stop" } } } });
  expect(replies[2].result).toMatchObject({ isError: true, structuredContent: { kind: "error", error: { code: "unsupported", details: { op: "agent_close" } } } });
  expect(replies[3].result).toMatchObject({ isError: true, structuredContent: { kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } } });
  expect(replies[4].result).toMatchObject({ isError: true, structuredContent: { kind: "error", error: { code: "unsupported", details: { op: "thread_retract" } } } });
});

it("a pane registry that cannot be written does not stop a token run", async () => {
  mkdirSync(join(dir, "pane-runs.json"));
  expect(await fap("scope")).toMatchObject({ kind: "ok", calls: expect.any(Array) });
});

it("never consults a plain shell's prompt or contents for agent read", async () => {
  const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ protocol: 22, version: "fixture", agents: [], workspaces: [], tabs: [], layouts: [],
    panes: [{ pane_id: "shell", terminal_id: "term", agent: null, tab_id: "tab", workspace_id: "ws", focused: false, revision: 1, agent_status: "unknown" }] });
  const prompt = spyOn(prompts, "readPrompt").mockRejectedValue(new Error("unexpected content read"));
  try {
    expect(await fap("thread_list")).toMatchObject({ kind: "ok", threads: [] });
    expect(await fap("thread_read", { thread: "shell", what: "state" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
    expect(prompt).not.toHaveBeenCalled();
  } finally { snapshot.mockRestore(); prompt.mockRestore(); }
});

it("drops a terminal result when its agent returns to work during the read", async () => {
  start();
  const pane = { pane_id: "agent", terminal_id: "term", agent: "claude", tab_id: "tab", workspace_id: "ws", focused: false, revision: 1, agent_status: "done" as const };
  const snapshot = { protocol: 22, version: "fixture", agents: [], workspaces: [], tabs: [], layouts: [], panes: [pane] };
  const snap = spyOn(herdr, "sessionSnapshot").mockResolvedValue(snapshot);
  const info = { agent: "claude", status: "done", prompt: null, pane, panes: [pane], snapshot };
  const prompt = spyOn(prompts, "readPrompt").mockResolvedValueOnce(info).mockResolvedValueOnce({ ...info, status: "working" });
  const history = spyOn(conversation, "paneConversation").mockResolvedValue({ source: "claude-transcript", turns: [], metadata: { model: null, reasoning_effort: null }, cursor: null, history_id: "fixture", version: "1" });
  try {
    const reply = await fap("thread_read", { thread: "agent", what: "result" }) as Record<string, any>;
    expect(reply).toMatchObject({ kind: "ok", ovis: { kind: "state", state: { state: "working" } } });
    expect(reply.ovis).not.toHaveProperty("final_message");
  } finally { history.mockRestore(); prompt.mockRestore(); snap.mockRestore(); }
});

it("defaults to local delegation after an unrelated preference is saved and reloaded", async () => {
  new PreferenceStore(dir).set({ settings: { theme: "dark" } });
  setting = harnessToolSetting(new PreferenceStore(dir).get().settings.agentHarnessTool);
  expect(setting).toEqual({ level: "start", depth: 1, harnesses: ["claude", "codex", "copilot", "opencode", "agy", "gjc", "gemini", "kiro", "kimi", "qwen", "omo", "omp"] });
  expect(await fap("scope")).toMatchObject({ kind: "ok", calls: expect.arrayContaining(["thread_create", "thread_send"]) });
});

it("a saved view policy still refuses create, send, and privileged reads after restart", async () => {
  new PreferenceStore(dir).set({ settings: { agentHarnessTool: { level: "view", depth: 1, harnesses: ["gjc"] } } });
  setting = harnessToolSetting(new PreferenceStore(dir).get().settings.agentHarnessTool);
  expect(await fap("thread_create", { harness: "gjc" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_send", { thread: "other", message: "hi" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_read", { thread: "other", what: "result" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_read", { thread: "other", wait_ms: 1000 })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_close", { thread: "other" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
  expect(await fap("scope")).toEqual({ kind: "ok", calls: ["harnesses", "devices", "thread_list", "thread_read", "sessions"] });
});

it("refuses a start on an unknown remote device without starting it", async () => {
  start();
  expect(await fap("thread_create", { device: "other", harness: "gjc" }))
    .toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { ovis_code: "bad_request" } } });
});

it("thread_create rejects unknown parameters like mode and args", async () => {
  start();
  for (const name of ["mode", "args"]) {
    expect(await fap("thread_create", { harness: "gjc", [name]: "x" }))
      .toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { unknown: [name] } } });
  }
});

it("a send to oneself is refused", async () => {
  start();
  expect(await fap("thread_send", { thread: "t1", message: "ignored" }))
    .toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "self_target" } } });
});

it("tool discovery during session opening confers no data access; the depth ceiling also applies to RPC", async () => {
  start();
  const parent = hub.runs.verify(token);
  if (!parent) throw new Error("missing parent");
  const child = hub.runs.reserve(1);
  const secret = readFileSync(child.tokenFile, "utf8");
  expect(await fap("scope", {}, secret)).toEqual({ kind: "ok", calls: ["harnesses", "devices", "thread_list", "thread_read", "sessions"] });
  expect(await fap("devices", {}, secret)).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  child.bind({ self: "child", harness: "gjc", started_by: parent.id, root: parent.id, depth: 1 });
  expect(await fap("thread_send", { thread: "other", message: "hello" }, secret)).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("thread_close", { thread: "other" }, secret)).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
});

it.each([1, 2, 3] as const)("a run at depth %d cannot start, even with the local harness granted", async depth => {
  setting = { level: "start", depth, harnesses: ["gjc"] };
  const parent = hub.runs.verify(token);
  if (!parent) throw new Error("missing parent");
  let starter = parent.id;
  let leaf = "";
  for (let i = 1; i <= depth; i++) {
    const r = hub.runs.reserve();
    r.bind({ self: `child-${i}`, root: parent.id, depth: i, started_by: starter, harness: "gjc" });
    leaf = readFileSync(r.tokenFile, "utf8");
    starter = r.id;
  }
  expect(await fap("thread_create", { harness: "gjc" }, leaf))
    .toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "depth_exceeded" } } });
});

it("neither an unticked harness nor an approval verb can act", async () => {
  start();
  expect(await fap("thread_create", { harness: "other" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
  expect(await fap("approve", { session: "t1" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { op: "approve" } } });
  expect(await fap("scope", {}, "ordinary-http-token")).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
});

it("the 31st call in a minute is refused", async () => {
  for (let i = 0; i < 30; i++) expect(await fap("scope")).toMatchObject({ kind: "ok" });
  hub.close();
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")) });
  hub.listen();
  expect(await fap("scope")).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "rate_limited" } } });
});

it("the off switch rejects every call and revokes credentials already issued", async () => {
  setting = { ...setting, level: "off" };
  hub.settingsChanged();
  expect(await fap("thread_list")).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "tools_off" } } });
  expect(await fap("thread_close", { thread: "other" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "tools_off" } } });
  start();
  expect(await fap("scope")).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
});

it("depth holds from another process that uses the child's token", async () => {
  start();
  const parent = hub.runs.verify(token);
  if (!parent) throw new Error("missing parent");
  const child = hub.runs.reserve();
  child.bind({ self: "t2", root: parent.id, started_by: parent.id, depth: 1, harness: "gjc" });
  const relay = Bun.spawn([process.execPath, join(import.meta.dir, "mcp.ts"), "--socket", hub.address, "--token-file", child.tokenFile], {
    stdin: new Response(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "thread_create", arguments: { harness: "gjc" } } })}\n`),
    stdout: "pipe", stderr: "inherit",
  });
  const response = JSON.parse(await new Response(relay.stdout).text());
  expect(await relay.exited).toBe(0);
  expect(response.result.structuredContent).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "depth_exceeded" } } });
  expect(await fap("thread_send", { thread: "t1", message: "x" }, readFileSync(child.tokenFile, "utf8")))
    .toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "ancestor_target" } } });
});

it("a child of a harness given the built-in browser starts with its endpoint and only its own door, which carries the browser calls, and its token goes when the start fails", async () => {
  hub.close();
  const issued: string[] = [], dropped: string[] = [], bound: string[] = [];
  const acp = new AcpChildren(join(dir, "acp"));
  hub = new AgentToolHub({ dir, setting: () => ({ level: "start", depth: 1, harnesses: ["codex"] }), acp, resolve: () => ({ argv: ["/opt/codex-acp"] }),
    browser: {
      issue: (kind) => {
        issued.push(kind);
        return { command: ["/opt/ovis/ovis-server", "browser-cdp"], url: "http://127.0.0.1:4321", tokenFile: "/state/browser-tokens/codex-k.token", key: "codex-k", bind: (pane) => bound.push(pane) };
      },
      drop: (key) => dropped.push(key),
    } });
  hub.listen();
  let given: AcpStart | undefined;
  const started = spyOn(acp, "start").mockImplementation(async (options) => { given = options; throw new AcpUnavailable("no_keeper", "fixture"); });
  try {
    expect(await fap("thread_create", { harness: "codex", wire: "acp", cwd: dir })).toMatchObject({ kind: "error", error: { code: "harness_unavailable", details: { ovis_code: "start_failed" } } });
  } finally { started.mockRestore(); }
  expect(issued).toEqual(["codex"]);
  expect(given?.env).toMatchObject({ OVIS_BROWSER_CDP_URL: "http://127.0.0.1:4321", OVIS_BROWSER_TOKEN_FILE: "/state/browser-tokens/codex-k.token" });
  expect(given?.mcpServers?.map((server) => server.name)).toEqual(["ovis-agent"]);
  expect([dropped, bound]).toEqual([["codex-k"], []]);
});

it("preserves the remote PC's receipt with a rewritten session on remote thread_interrupt", async () => {
  hub.close();
  let clock = 10_000;
  const cards = new CrossPcCards(() => clock);
  const seen: { url: string; body: Record<string, unknown> }[] = [];
  hub = new AgentToolHub({
    dir,
    now: () => clock,
    cards,
    setting: () => ({ level: "start", depth: 1, harnesses: ["gjc"] }),
    acp: new AcpChildren(join(dir, "acp")),
    machines: () => [{ id: "pc-b", name: "Work PC", kind: "relay", state: "connected", enabled: true, error: null, snapshot: null }],
    reach: (machine) => machine === "pc-b" ? { url: "http://pc-b.test", token: "peer-tok" } : undefined,
    fetch: (async (input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seen.push({ url: String(input), body });
      if (body.verb === "thread_create") {
        return new Response(JSON.stringify({
          kind: "ok",
          thread: { thread: "t9", harness: "gjc", status: "idle", ovis: { session: { address: "t9", uid: "c9", machine: "local", harness: "gjc", drive: "terminal", tier: "B", owner: "agent", parent: null, real_tui: "attached", place: null } } },
          ovis: { receipt: { id: "r-open-1", verb: "open", at: "2026-12-09T00:00:00.000Z", session: "t9", turn_id: null, key: "k-remote", duplicate: false, via: "terminal", delivery: "confirmed" } },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        kind: "ok", thread: "t9", interrupted: true, turn_id: "c9.1",
        ovis: {
          outcome: "stopped",
          receipt: { id: "r-int-1", verb: "interrupt", at: "2026-12-09T00:00:00.000Z", session: "t9", turn_id: "c9.1", key: null, duplicate: false, via: "terminal", delivery: "confirmed" },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });
  const key = hub.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  const cred = readFileSync(key.tokenFile, "utf8");
  hub.listen();
  const creating = fap("thread_create", { device: "pc-b", harness: "gjc", idempotency_key: "k-remote" }, cred);
  let card = cards.shown("t1");
  for (let i = 0; !card && i < 50; i++) { await Bun.sleep(10); card = cards.shown("t1"); }
  if (!card) throw new Error("missing cross-pc card");
  clock += 2_000;
  expect(cards.answer({ pane_id: "t1", prompt_id: card.id, option_index: 1 }, "owner")).toBe("answered");
  expect(await creating).toMatchObject({ kind: "ok", thread: { thread: "pc-b/t9" } });
  const interrupted = await fap("thread_interrupt", { thread: "pc-b/t9" }, cred);
  expect(interrupted).toEqual({
    kind: "ok",
    thread: "pc-b/t9",
    interrupted: true,
    turn_id: "c9.1",
    ovis: {
      outcome: "stopped",
      receipt: { id: "r-int-1", verb: "interrupt", at: "2026-12-09T00:00:00.000Z", session: "pc-b/t9", turn_id: "c9.1", key: null, duplicate: false, via: "terminal", delivery: "confirmed" },
    },
  });
  expect(seen.at(-1)).toEqual({
    url: "http://pc-b.test/api/fap",
    body: { contract: "fap", caller: { run: key.id }, verb: "thread_interrupt", args: { thread: "t9" } },
  });
});
