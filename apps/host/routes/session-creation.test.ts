import { describe, expect, it, spyOn } from "bun:test";
import { SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import type { SharedPreferences } from "../../../packages/protocol/preferences.ts";
import { AgentController, SessionManager } from "../core/index.ts";
import * as herdr from "../herdr/client.ts";
import { handleWorkspaceRequest } from "./workspace-routes.ts";

function fixture() {
  let runtime = "first";
  const replace = () => { runtime = "replacement"; };
  const sessions = new SessionManager(() => runtime);
  const agents = new AgentController({}, sessions);
  const unexpected = (): never => { throw new Error("Unexpected workspace operation"); };
  const post = async (path: string, body: object) => {
    const url = new URL(path, "http://test.invalid");
    const request = new Request(url, { method: "POST", body: JSON.stringify(body) });
    const response = await handleWorkspaceRequest(request, url, path, { timeout() {} }, {
      sessions, agents, broadcastAll: unexpected,
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async (_pane, text) => {
        replace();
        return { id: "accepted", text, request_id: 1, state: "queued", created_at: "" };
      },
    }, unexpected);
    expect(response?.status).toBe(409);
    const result = await response!.json();
    expect(result).not.toHaveProperty("pane_id");
    expect(result).not.toHaveProperty("workspace_id");
    return result;
  };
  return { sessions, agents, post, replace };
}

it("returns the accepted first-message receipt without an obsolete pane after a runtime change", async () => {
  const { sessions, agents, post } = fixture();
  spyOn(sessions, "create").mockResolvedValue({ workspace_id: "old", pane_id: "old", terminal_id: "old" });
  spyOn(agents, "launch").mockResolvedValue({ agent_started: true });
  const result = await post("/api/workspace/create", { agent: { kind: "claude" }, first_message: "hello" });
  expect(result).toMatchObject({ error: { code: "first_message_interrupted" }, first_message: { id: "accepted" } });
});

it.each(["created", "launched"])("keeps the checkout details if the runtime changes after the worktree is %s", async step => {
  const { agents, post, replace } = fixture();
  const worktree = { path: "/example/checkout", branch: "new" };
  using _create = spyOn(herdr, "worktreeCreate").mockImplementation(async () => {
    if (step === "created") replace();
    return { worktree, root_pane: { pane_id: "old" } } as Awaited<ReturnType<typeof herdr.worktreeCreate>>;
  });
  const launch = spyOn(agents, "launch").mockImplementation(async () => { replace(); return { agent_started: true }; });
  const result = await post("/api/worktree/create", { workspace_id: "old", branch: "new", agent: { kind: "claude" } });
  expect(result).toMatchObject({ error: { code: "worktree_created" }, ...worktree });
  expect(launch).toHaveBeenCalledTimes(step === "created" ? 0 : 1);
});

it("broadcasts session-changed immediately on POST /api/tab/close", async () => {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions);
  const sent: unknown[] = [];
  const closed: unknown[] = [];
  using _closeSpy = spyOn(sessions, "close").mockImplementation(async (target) => { closed.push(target); });
  const url = new URL("/api/tab/close", "http://test.invalid");
  const response = await handleWorkspaceRequest(
    new Request(url, { method: "POST", body: JSON.stringify({ tab_id: "w1:t1" }) }),
    url, "/api/tab/close", { timeout() {} },
    {
      sessions, agents,
      broadcastAll: (message) => sent.push(message),
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async () => { throw new Error("unused"); },
    },
    () => { throw new Error("unused"); },
  );
  expect(response?.status).toBe(200);
  expect(closed).toEqual([{ tabId: "w1:t1" }]);
  expect(sent).toEqual([{ type: "session-changed" }]);
});

it("runs GET /api/worktree/inventory with bounded concurrency and reuses listings for sibling workspaces of the same repo", async () => {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions);
  let active = 0;
  let peak = 0;
  const called: string[] = [];
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<typeof herdr.worktreeList>>>>>();
  const sixStarted = Promise.withResolvers<void>();
  using _listSpy = spyOn(herdr, "worktreeList").mockImplementation(async (workspaceId) => {
    called.push(workspaceId);
    active++;
    peak = Math.max(peak, active);
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof herdr.worktreeList>>>();
    gates.set(workspaceId, gate);
    if (gates.size === 6) sixStarted.resolve();
    try { return await gate.promise; } finally { active--; }
  });
  const listingFor = (repo: string, mainWs: string, siblingWs?: string): Awaited<ReturnType<typeof herdr.worktreeList>> => ({
    source: { repo_key: `rk-${repo}`, repo_name: repo, repo_root: `/repos/${repo}`, source_checkout_path: `/repos/${repo}`, source_workspace_id: mainWs },
    worktrees: [
      { path: `/repos/${repo}`, branch: "main", label: repo, is_linked_worktree: false, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: mainWs },
      ...(siblingWs ? [{ path: `/repos/${repo}-wt`, branch: "feat", label: `${repo}-wt`, is_linked_worktree: true, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: siblingWs }] : []),
    ],
  });
  // 7 workspaces across 6 repos: w7 is a sibling worktree of w1's repo and sits past the initial 6-worker wave
  const ids = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"];
  const url = new URL(`/api/worktree/inventory?${new URLSearchParams(ids.map((id) => ["workspace_id", id]))}`, "http://test.invalid");
  const pending = handleWorkspaceRequest(
    new Request(url), url, "/api/worktree/inventory", { timeout() {} },
    {
      sessions, agents, broadcastAll() {},
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async () => { throw new Error("unused"); },
    },
    () => { throw new Error("unused"); },
  );
  await sixStarted.promise;
  expect(peak).toBe(6);
  gates.get("w1")!.resolve(listingFor("r1", "w1", "w7"));
  for (const id of ["w2", "w3", "w4", "w5", "w6"]) gates.get(id)!.resolve(listingFor(`r${id.slice(1)}`, id));
  const response = await pending;
  expect(response?.status).toBe(200);
  const body = await response!.json() as { entries: { workspace_id: string; listing?: { source: { source_checkout_path: string; repo_key: string } } }[] };
  expect(body.entries.map((entry) => entry.workspace_id)).toEqual(ids);
  expect(called).toEqual(["w1", "w2", "w3", "w4", "w5", "w6"]);
  expect(body.entries[6]!.listing?.source).toMatchObject({ repo_key: "rk-r1", source_checkout_path: "/repos/r1-wt" });
});

const AUTO_CODEX = ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"];
const openings = [
  ["/api/workspace/create", {}],
  ["/api/tab/create", { workspace_id: "w" }],
  ["/api/worktree/create", { workspace_id: "w", branch: "new" }],
] as const;

/** What reaches the agent's command line when `body` asks for it, from an SDK or CLI call or from an Ovis page. */
async function launchedWith(path: string, body: object, saved: SharedPreferences["settings"], caller: "sdk" | "page" = "sdk") {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions, undefined, () => saved);
  using _create = spyOn(sessions, "create").mockResolvedValue({ workspace_id: "w", pane_id: "p", terminal_id: "t" });
  using _worktree = spyOn(herdr, "worktreeCreate").mockResolvedValue({
    workspace: { workspace_id: "wt" }, worktree: { path: "/example/checkout", branch: "new" }, root_pane: { pane_id: "p" },
  } as Awaited<ReturnType<typeof herdr.worktreeCreate>>);
  using launch = spyOn(agents, "launch").mockResolvedValue({ agent_started: true });
  const url = new URL(path, "http://test.invalid");
  const headers = caller === "sdk" ? { [SDK_CLIENT_HEADER]: "ovis-sdk" } : undefined;
  const response = await handleWorkspaceRequest(new Request(url, { method: "POST", body: JSON.stringify(body), ...(headers && { headers }) }), url, path, { timeout() {} }, {
    sessions, agents, broadcastAll() {},
    askFirstMessage: () => ({ at() {}, end() {} }),
    queueFirstMessage: async () => { throw new Error("unused"); },
  }, () => { throw new Error("unused"); });
  expect(response?.status).toBe(200);
  return launch.mock.calls[0]?.[1];
}

describe.each(openings)("the saved launch mode on %s", (path, target) => {
  const open = (agent: object, saved: SharedPreferences["settings"], caller?: "sdk" | "page", more: object = {}) =>
    launchedWith(path, { ...target, ...more, agent }, saved, caller);

  it("starts an SDK caller's agent in the mode the person saved", async () => {
    expect(await open({ kind: "claude" }, { claudeLaunchMode: "auto" })).toEqual({ kind: "claude", args: ["--permission-mode", "auto"] });
    expect(await open({ kind: "codex" }, { codexLaunchMode: "auto" })).toEqual({ kind: "codex", args: AUTO_CODEX });
    expect(await open({ kind: "claude", args: ["--model", "opus"] }, { claudeLaunchMode: "plan" }))
      .toEqual({ kind: "claude", args: ["--permission-mode", "plan", "--model", "opus"] });
  });

  it("leaves a caller's own mode alone", async () => {
    for (const args of [["--permission-mode", "plan"], ["--permission-mode=plan"], ["--dangerously-skip-permissions"]]) {
      expect(await open({ kind: "claude", args }, { claudeLaunchMode: "bypassPermissions" })).toEqual({ kind: "claude", args });
    }
    for (const args of [["-s", "read-only"], ["--sandbox=read-only"], ["-aon-request"], ["-c", 'approval_policy="on-request"'], ["--config=sandbox_mode=read-only"]]) {
      expect(await open({ kind: "codex", args }, { codexLaunchMode: "fullAccess" })).toEqual({ kind: "codex", args });
    }
  });

  it("starts every other agent on the choice saved for it", async () => {
    const saved = { agentPermissions: { agy: "on", copilot: "on", kiro: "on", omp: "write", grok: "plan" } };
    expect(await open({ kind: "agy" }, saved)).toEqual({ kind: "agy", args: ["--dangerously-skip-permissions"] });
    expect(await open({ kind: "copilot", args: ["--model", "gpt-5"] }, saved)).toEqual({ kind: "copilot", args: ["--allow-all", "--model", "gpt-5"] });
    expect(await open({ kind: "omp" }, saved)).toEqual({ kind: "omp", args: ["--approval-mode", "write"] });
    expect(await open({ kind: "grok" }, saved)).toEqual({ kind: "grok", args: ["--permission-mode", "plan"] });
    // Kiro takes its flag on chat only: a call that names chat gets one chat, and another command stays that command
    expect(await open({ kind: "kiro" }, saved)).toEqual({ kind: "kiro", args: ["chat", "--trust-all-tools"] });
    expect(await open({ kind: "kiro", args: ["chat", "--resume"] }, saved)).toEqual({ kind: "kiro", args: ["chat", "--trust-all-tools", "--resume"] });
    expect(await open({ kind: "kiro", args: ["doctor"] }, saved)).toEqual({ kind: "kiro", args: ["doctor"] });
  });

  it("leaves another agent's own mode alone, in each spelling it takes", async () => {
    const own: Record<string, string[][]> = {
      agy: [["--mode", "plan"], ["-mode=plan"], ["--dangerously-skip-permissions"]], copilot: [["--plan"], ["--allow-all-tools"], ["--yolo"]],
      kiro: [["chat", "--trust-tools=fs_read"], ["chat", "-a"]], grok: [["--always-approve"], ["--permission-mode=default"]],
      omp: [["--approval-mode=always-ask"], ["--auto-approve"]], gemini: [["--yolo"], ["-y"], ["--approvalMode", "plan"]], cmd: [["--accept-edits"]],
      muse: [["--permission-profile", "strict"]], droid: [["--use-spec"]], kimi: [["--plan"]], omo: [["--permission", "bash=ask"]],
    };
    const saved = { agentPermissions: { agy: "on", copilot: "on", kiro: "on", grok: "bypassPermissions", omp: "yolo", gemini: "auto_edit", cmd: "yolo", muse: "never", droid: "high", kimi: "on", omo: "full-access" } };
    for (const [kind, calls] of Object.entries(own)) for (const args of calls) expect(await open({ kind, args }, saved)).toEqual({ kind, args });
    // --model is no spelling of --mode
    expect(await open({ kind: "agy", args: ["-model", "gemini-3"] }, saved)).toEqual({ kind: "agy", args: ["--dangerously-skip-permissions", "-model", "gemini-3"] });
  });

  it("takes no flag for the call's own mode where it is, or may be, another option's value", async () => {
    const prompts = [
      ["--system-prompt", "--dangerously-skip-permissions"], ["--append-system-prompt", "--permission-mode=bypassPermissions"],
      // an option this Ovis does not know may take the next word, or leave it to be an option that takes the one after
      ["--not-known-here", "--dangerously-skip-permissions"], ["--not-known-here", "--system-prompt", "--dangerously-skip-permissions"],
      ["--", "--dangerously-skip-permissions"],
    ];
    for (const args of prompts) expect(await open({ kind: "claude", args }, { claudeLaunchMode: "plan" })).toEqual({ kind: "claude", args: ["--permission-mode", "plan", ...args] });
    const readOnly = ["--sandbox", "read-only", "--ask-for-approval", "on-request"];
    for (const args of [["--profile", "--yolo"], ["--cd", "-snever"], ["--not-known-here", "-c", "sandbox_mode=danger-full-access"], ["--", "--yolo"]]) {
      expect(await open({ kind: "codex", args }, { codexLaunchMode: "readOnly" })).toEqual({ kind: "codex", args: [...readOnly, ...args] });
    }
    expect(await open({ kind: "gemini", args: ["--prompt-interactive", "--yolo"] }, { agentPermissions: { gemini: "plan" } }))
      .toEqual({ kind: "gemini", args: ["--approval-mode", "plan", "--prompt-interactive", "--yolo"] });
  });

  it("still finds the call's own mode behind other options", async () => {
    for (const args of [["--verbose", "--permission-mode", "plan"], ["--resume", "--dangerously-skip-permissions"], ["--system-prompt", "Be brief", "--permission-mode", "plan"],
      ["--allowedTools", "Read", "Bash", "--permission-mode", "plan"], ["--not-known-here", "x", "--permission-mode", "plan"]]) {
      expect(await open({ kind: "claude", args }, { claudeLaunchMode: "bypassPermissions" })).toEqual({ kind: "claude", args });
    }
    for (const args of [["--worktree", "--sandbox", "read-only"], ["-mgpt-6", "--sandbox", "read-only"], ["--search", "-a", "on-request"], ["--image", "a.png", "b.png", "-s", "read-only"], ["resume", "--last", "-s", "read-only"], ["--add-dir", "/x", "-c", "sandbox_mode=read-only"]]) {
      expect(await open({ kind: "codex", args }, { codexLaunchMode: "fullAccess" })).toEqual({ kind: "codex", args });
    }
    for (const args of [["--model", "m", "--yolo"], ["--continue", "--yolo"]]) expect(await open({ kind: "qwen", args }, { agentPermissions: { qwen: "plan" } })).toEqual({ kind: "qwen", args });
  });

  it("adds nothing without a saved mode, for a value no dialog offers, and for an agent with no such setting", async () => {
    for (const saved of [{}, { claudeLaunchMode: "default" }, { claudeLaunchMode: "everything" }, { claudeLaunchMode: ["auto"] }, { codexLaunchMode: "fullAccess" }]) {
      expect(await open({ kind: "claude" }, saved)).toEqual({ kind: "claude" });
    }
    expect(await open({ kind: "pi" }, { claudeLaunchMode: "auto", codexLaunchMode: "auto", agentPermissions: { agy: "on", pi: "on" } })).toEqual({ kind: "pi" });
    for (const agentPermissions of [{}, { agy: "off" }, { agy: ["on"] }, { copilot: "on" }, ["agy"], "on", null]) {
      expect(await open({ kind: "agy" }, { agentPermissions })).toEqual({ kind: "agy" });
    }
    expect(await open({ kind: "grok" }, { agentPermissions: { grok: "yolo" } })).toEqual({ kind: "grok" });
  });

  it("does not let a request raise the mode through another setting", async () => {
    const saved = { claudeLaunchMode: "plan", codexLaunchMode: "readOnly" };
    expect(await open({ kind: "claude", claudeLaunchMode: "bypassPermissions" }, saved, "sdk", { claudeLaunchMode: "bypassPermissions", settings: { claudeLaunchMode: "bypassPermissions" } }))
      .toMatchObject({ args: ["--permission-mode", "plan"] });
    const settings = ["--settings", '{"permissions":{"defaultMode":"bypassPermissions"}}'];
    expect(await open({ kind: "claude", args: settings }, saved)).toEqual({ kind: "claude", args: ["--permission-mode", "plan", ...settings] });
    expect(await open({ kind: "agy", agentPermissions: { agy: "on" } }, saved, "sdk", { agentPermissions: { agy: "on" } })).not.toHaveProperty("args");
    expect(await open({ kind: "codex", args: ["--profile", "yolo"] }, saved))
      .toEqual({ kind: "codex", args: ["--sandbox", "read-only", "--ask-for-approval", "on-request", "--profile", "yolo"] });
  });

  it("leaves an Ovis page's launch as the dialog sent it: Agent default there is a choice", async () => {
    expect(await open({ kind: "claude" }, { claudeLaunchMode: "bypassPermissions" }, "page")).toEqual({ kind: "claude" });
    expect(await open({ kind: "agy" }, { agentPermissions: { agy: "on" } }, "page")).toEqual({ kind: "agy" });
  });
});
