import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_FILE_READ_BYTES,
  OVIS_SDK_SURFACE,
  type OvisTransport,
  type OvisWebSocketLike,
  createOvisClient,
  getSurfaceEntry,
  invokeSurface,
  listSurfaceEntries,
} from "./index.ts";
import { createLocalFileScopeResolver, validateAllowedRoots } from "./local.ts";

class StubFapSocket implements OvisWebSocketLike {
  readonly CONNECTING = 0 as const;
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readonly CLOSED = 3 as const;
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(
    private readonly onCall?: (op: string, params: Record<string, unknown>) => void,
    private readonly access: "operate" | "read" = "operate",
  ) {}

  open(): void {
    this.readyState = this.OPEN;
    this.onopen?.({});
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    const raw = typeof data === "string" ? data : new TextDecoder().decode(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    const frame = JSON.parse(raw) as { id?: number; method?: string; params?: { op?: string; params?: Record<string, unknown> } };
    if (frame.method === "hello") {
      this.onmessage?.({
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            link: 1,
            wire: 1,
            ops: this.access === "read"
              ? ["harnesses", "thread_list", "thread_read"]
              : [
                  "harnesses",
                  "models",
                  "thread_list",
                  "thread_create",
                  "thread_read",
                  "thread_send",
                  "thread_interrupt",
                  "thread_retract",
                  "thread_set_model",
                  "thread_set_reasoning",
                  "thread_config_get",
                  "thread_config_set",
                  "thread_rename",
                  "thread_close",
                  "request_answer",
                  "entity_cancel",
                  "sessions",
                ],
            access: this.access,
            preset_ceiling: "auto",
          },
        }),
      });
    } else if (frame.method === "call") {
      const op = frame.params?.op ?? "";
      this.onCall?.(op, frame.params?.params ?? {});
      const result = op === "thread_create" ? { kind: "ok", thread: "th-9" } : { kind: "ok", op };
      this.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) });
    }
  }

  close(): void {
    this.readyState = this.CLOSED;
    this.onclose?.({});
  }
}

describe("OVIS_SDK_SURFACE and invokeSurface", () => {
  it("registers unique, schema-strict tools across all six SDK categories", () => {
    const names = OVIS_SDK_SURFACE.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);

    const categories = new Set(OVIS_SDK_SURFACE.map((e) => e.category));
    expect(categories).toEqual(new Set(["machines", "agents", "terminals", "workspaces", "files", "usage"]));

    for (const entry of OVIS_SDK_SURFACE) {
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.inputSchema.type).toBe("object");
      expect(entry.inputSchema.additionalProperties).toBe(false);
      expect(entry.access === "read" || entry.access === "write").toBe(true);
      expect(getSurfaceEntry(entry.name)).toBe(entry);
    }

    expect(listSurfaceEntries({ access: "read" }).every((e) => e.access === "read")).toBe(true);
    expect(listSurfaceEntries({ category: "usage" }).map((e) => e.name)).toEqual(["usage.quotas", "usage.accounts"]);

    // Independent passive read-only tool allowlist (NOT derived from the registry).
    const EXPECTED_PASSIVE_READ_ONLY_TOOLS = [
      "agents.harnesses",
      "agents.list",
      "agents.read",
      "files.search_conversation",
      "machines.list",
      "terminals.list",
      "terminals.read",
      "workspaces.list",
      "workspaces.worktrees_list",
    ];
    expect(listSurfaceEntries({ readOnly: true }).map((e) => e.name).sort()).toEqual(EXPECTED_PASSIVE_READ_ONLY_TOOLS);
    // Handoff tools belong to Part B and must not be registered in Part C.
    expect(getSurfaceEntry("agents.open_in_terminal")).toBeUndefined();
    expect(getSurfaceEntry("agents.release_handoff")).toBeUndefined();
    // Unscoped file tools are withheld from default MCP surface.
    expect(listSurfaceEntries({ defaultMcp: false }).map((e) => e.name).sort()).toEqual([
      "files.diff",
      "files.read",
      "files.stat",
    ]);
  });

  it("withholds side-effecting reads, verifySourceBoot, and operate FAP links in readOnly mode", async () => {
    const seenHttpPaths: string[] = [];
    const seenSocketPaths: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) {
        seenHttpPaths.push(path);
        if (path === "/api/session/passive") {
          return new Response(
            JSON.stringify({ snapshot: { protocol: 22, version: "1", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ machines: [] }), { status: 200, headers: { "content-type": "application/json" } });
      },
      openSocket(path) {
        seenSocketPaths.push(path);
        const ws = new StubFapSocket(undefined, path.includes("mode=read") ? "read" : "operate");
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });

    // Every withheld read tool MUST be blocked under readOnly: true with zero host/socket calls.
    const withheldCalls: Array<[string, Record<string, unknown>]> = [
      ["files.read", { path: "/etc/passwd" }],
      ["files.stat", { path: "/etc/passwd" }],
      ["files.diff", {}],
      ["agents.models", { harness: "codex" }],
      ["agents.config_get", { threadId: "th-1" }],
      ["agents.sessions", { harness: "codex" }],
      ["usage.quotas", {}],
      ["usage.accounts", {}],
    ];
    for (const [tool, input] of withheldCalls) {
      await expect(invokeSurface(client, tool, input, { readOnly: true })).rejects.toMatchObject({
        kind: "forbidden",
        code: "read_only",
      });
    }
    // machines.list with verifySourceBoot is also refused in readOnly mode.
    await expect(
      invokeSurface(client, "machines.list", { verifySourceBoot: "pc-1" }, { readOnly: true }),
    ).rejects.toMatchObject({
      kind: "forbidden",
      code: "read_only",
    });
    expect(seenHttpPaths).toEqual([]);
    expect(seenSocketPaths).toEqual([]);

    // Passive roster reads (terminals.list, workspaces.list) succeed under readOnly: true via /api/session/passive.
    expect(await invokeSurface(client, "terminals.list", {}, { readOnly: true })).toEqual([]);
    expect(await invokeSurface(client, "workspaces.list", {}, { readOnly: true })).toEqual([]);
    expect(seenHttpPaths).toEqual(["/api/session/passive", "/api/session/passive"]);

    // Opening an operate link first, then invoking a readOnly agent tool must open a SEPARATE mode=read socket.
    await invokeSurface(client, "agents.list", {});
    await invokeSurface(client, "agents.list", {}, { readOnly: true });
    expect(seenSocketPaths).toEqual(["/ws/fap", "/ws/fap?mode=read"]);
  });

  it("validates declared JSON Schema constraints and ignores inherited prototype properties", async () => {
    let hostCalls = 0;
    const transport: OvisTransport = {
      fetch: async () => {
        hostCalls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      },
      openSocket: () => {
        const ws = new StubFapSocket();
        queueMicrotask(() => ws.open());
        return ws;
      },
    };
    await using client = createOvisClient({ transport });

    // Integer / minimum / maximum / enum / exclusiveMinimum constraints:
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", limit: 0 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", limit: 201 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", limit: 1.5 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", view: "invalid" })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "terminals.resize", { paneId: "p1", direction: "left", amount: 0 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "terminals.resize", { paneId: "p1", direction: "left", amount: 0.75 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "workspaces.create", { agent: { kind: "codex", extra: 1 } })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "workspaces.create", { env: { A: 123 } })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "files.read", { path: "/a", maxBytes: 0 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });

    // Inherited prototype properties are ignored (treated as missing).
    const inherited = Object.create({ paneId: "w1:p1", text: "hi" }) as Record<string, unknown>;
    await expect(invokeSurface(client, "terminals.read", inherited)).rejects.toMatchObject({
      kind: "usage",
      code: "missing_argument",
    });

    expect(hostCalls).toBe(0);
  });

  it("enforces readOnly, unknown tools, unknown options, required fields, and machineId routing", async () => {
    const seenPaths: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) {
        seenPaths.push(path);
        if (path.startsWith("/api/machines/m2/session")) {
          return new Response(
            JSON.stringify({ snapshot: { protocol: 22, version: "1", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (path.startsWith("/api/machines")) {
          return new Response(JSON.stringify({ machines: [] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (path.startsWith("/api/fs/file")) {
          return new Response("abc", { status: 200, headers: { "content-type": "text/plain" } });
        }
        if (path.startsWith("/api/usage")) {
          return new Response(JSON.stringify({ providers: [] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      },
      openSocket() {
        const ws = new StubFapSocket();
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });

    // Unknown tool -> not_found
    await expect(invokeSurface(client, "nonexistent.tool", {})).rejects.toMatchObject({
      kind: "not_found",
      code: "unknown_tool",
    });

    // readOnly blocks write tools while allowing read tools
    await expect(invokeSurface(client, "terminals.send", { paneId: "p1", text: "hi" }, { readOnly: true })).rejects.toMatchObject({
      kind: "forbidden",
      code: "read_only",
    });
    const machinesRes = await invokeSurface(client, "machines.list", {}, { readOnly: true });
    expect(machinesRes).toEqual({ machines: [] });

    // Unknown input key -> usage
    await expect(invokeSurface(client, "machines.list", { bogus: 1 })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });

    // Missing required argument -> usage
    await expect(invokeSurface(client, "terminals.read", {})).rejects.toMatchObject({
      kind: "usage",
      code: "missing_argument",
    });

    // Dispatches across categories + machineId scoping + files.read text serialization
    const panes = await invokeSurface(client, "terminals.list", { machineId: "m2" });
    expect(panes).toEqual([]);
    expect(seenPaths).toContain("/api/machines/m2/session?passive=1");

    const created = await invokeSurface(client, "agents.create", { harness: "codex" });
    expect(created).toEqual({ threadId: "th-9", result: { kind: "ok", thread: "th-9" } });

    const readText = await invokeSurface(client, "files.read", { path: "/tmp/a.txt" });
    expect(readText).toEqual({ path: "/tmp/a.txt", contentType: "text/plain", size: 3, text: "abc" });

    const usageAccounts = await invokeSurface(client, "usage.accounts", {});
    expect(usageAccounts).toEqual({ accounts: [], removed: [] });
  });

  it("refuses remote machineId on FAP agents.* surface tools cleanly with unsupported OvisError", async () => {
    let socketOpens = 0;
    const transport: OvisTransport = {
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      openSocket() {
        socketOpens += 1;
        const ws = new StubFapSocket();
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });
    await expect(invokeSurface(client, "agents.list", { machineId: "pc-2" })).rejects.toMatchObject({
      kind: "unsupported",
      code: "remote_fap_unsupported",
    });
    await expect(invokeSurface(client, "agents.list", { machineId: "pc-2" }, { readOnly: true })).rejects.toMatchObject({
      kind: "unsupported",
      code: "remote_fap_unsupported",
    });
    expect(socketOpens).toBe(0);
  });

  it("aligns all agents.* surface schemas and wire params with upstream FAP ops", async () => {
    const calls: { op: string; params: Record<string, unknown> }[] = [];
    const transport: OvisTransport = {
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      openSocket() {
        const ws = new StubFapSocket((op, params) => calls.push({ op, params }));
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });

    // Schema assertions for the 9+ fixed ops
    expect(getSurfaceEntry("agents.models")?.inputSchema.required).toEqual(["harness"]);
    expect(getSurfaceEntry("agents.sessions")?.inputSchema.required).toEqual(["harness"]);
    expect(getSurfaceEntry("agents.set_reasoning")?.inputSchema.required).toEqual(["threadId", "level"]);
    expect(getSurfaceEntry("agents.config_set")?.inputSchema.required).toEqual(["threadId", "config_id", "value"]);
    expect(getSurfaceEntry("agents.cancel_entity")?.inputSchema.required).toEqual(["threadId", "entityId", "entity"]);
    expect(getSurfaceEntry("agents.retract")?.inputSchema.required).toEqual(["threadId", "turn_id"]);
    expect("permission_preset" in (getSurfaceEntry("agents.create")?.inputSchema.properties ?? {})).toBe(true);
    expect("preset" in (getSurfaceEntry("agents.create")?.inputSchema.properties ?? {})).toBe(false);

    // Reject old/invalid field names & missing required fields via invokeSurface
    await expect(invokeSurface(client, "agents.models", {})).rejects.toMatchObject({ kind: "usage", code: "missing_argument" });
    await expect(invokeSurface(client, "agents.sessions", {})).rejects.toMatchObject({ kind: "usage", code: "missing_argument" });
    await expect(invokeSurface(client, "agents.set_reasoning", { threadId: "th-1", reasoning: "high" })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.config_set", { threadId: "th-1", config: { a: 1 } })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.list", { all: true })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "th-1", tail: 5 })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.set_model", { threadId: "th-1", model: "m", reasoning: "high" })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.send", { threadId: "th-1", message: "hi", steer: true })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.create", { preset: "auto" })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });

    // Dispatch all aligned agents.* FAP ops and assert exact wire params
    await invokeSurface(client, "agents.harnesses", { account: true });
    await invokeSurface(client, "agents.models", { harness: "codex", refresh: true });
    await invokeSurface(client, "agents.list", { all_scope: true, state: ["running"] });
    await invokeSurface(client, "agents.create", {
      harness: "codex",
      cwd: "/repo",
      permission_preset: "read-only",
      reasoning: "high",
      requests: "wait",
    });
    await invokeSurface(client, "agents.read", {
      threadId: "th-9",
      cursor: "cur-1",
      max_bytes: 4096,
      wait_ms: 200,
      limit: 10,
      view: "messages",
    });
    await invokeSurface(client, "agents.send", {
      threadId: "th-9",
      message: "ping",
      delivery: "follow_up",
      expected_turn_id: "turn-1",
      idempotency_key: "k-1",
    });
    await invokeSurface(client, "agents.set_model", {
      threadId: "th-9",
      model: "gpt-5",
      provider: "openai",
      idempotency_key: "k-2",
    });
    await invokeSurface(client, "agents.set_reasoning", {
      threadId: "th-9",
      level: "high",
      scope: "session",
      idempotency_key: "k-3",
    });
    await invokeSurface(client, "agents.config_set", {
      threadId: "th-9",
      config_id: "sandbox",
      value: true,
    });
    await invokeSurface(client, "agents.config_set", {
      threadId: "th-9",
      config_id: "sandbox",
      value: null,
    });
    await invokeSurface(client, "agents.sessions", {
      harness: "codex",
      cwd: "/repo",
      cursor: "pg-1",
      surface: "app-server",
    });
    await invokeSurface(client, "agents.cancel_entity", {
      threadId: "th-9",
      entityId: "tc-1",
      entity: "tool_call",
    });
    await invokeSurface(client, "agents.answer_request", {
      threadId: "th-9",
      requestId: "req-1",
      option_id: "allow_once",
      comment: "looks good",
    });

    expect(calls).toEqual([
      { op: "harnesses", params: { account: true } },
      { op: "models", params: { harness: "codex", refresh: true } },
      { op: "thread_list", params: { all_scope: true, state: ["running"] } },
      {
        op: "thread_create",
        params: { harness: "codex", cwd: "/repo", permission_preset: "read-only", reasoning: "high", requests: "wait" },
      },
      {
        op: "thread_read",
        params: { thread: "th-9", cursor: "cur-1", max_bytes: 4096, wait_ms: 200, limit: 10, view: "messages" },
      },
      {
        op: "thread_send",
        params: { thread: "th-9", message: "ping", delivery: "follow_up", expected_turn_id: "turn-1", idempotency_key: "k-1" },
      },
      {
        op: "thread_set_model",
        params: { thread: "th-9", idempotency_key: "k-2", model: "gpt-5", provider: "openai" },
      },
      {
        op: "thread_set_reasoning",
        params: { thread: "th-9", idempotency_key: "k-3", level: "high", scope: "session" },
      },
      { op: "thread_config_set", params: { thread: "th-9", config_id: "sandbox", value: true } },
      { op: "thread_config_set", params: { thread: "th-9", config_id: "sandbox", value: null } },
      { op: "sessions", params: { harness: "codex", cwd: "/repo", cursor: "pg-1", surface: "app-server" } },
      { op: "entity_cancel", params: { thread: "th-9", entity: "tool_call", entity_id: "tc-1" } },
      { op: "request_answer", params: { thread: "th-9", request_id: "req-1", option_id: "allow_once", comment: "looks good" } },
    ]);
  });

  it("enforces workspace-scoped files.{read,stat,diff} containment and unconditionally denies Ovis state & credentials", async () => {
    const sandbox = mkdtempSync(join(tmpdir(), "ovis-sdk-scope-"));
    const workspace = join(sandbox, "workspace");
    const outside = join(sandbox, "outside");
    const fakeHome = join(sandbox, "home");
    const stateDir = join(sandbox, "custom-ovis-state");
    mkdirSync(join(workspace, "src"), { recursive: true });
    mkdirSync(join(workspace, ".ssh"), { recursive: true });
    mkdirSync(join(workspace, ".aws"), { recursive: true });
    mkdirSync(join(workspace, ".claude"), { recursive: true });
    mkdirSync(join(workspace, ".codex"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(fakeHome, ".local", "state", "ovis"), { recursive: true });
    mkdirSync(join(fakeHome, ".config", "ovis-dev"), { recursive: true });
    mkdirSync(join(fakeHome, ".ovis"), { recursive: true });
    mkdirSync(stateDir, { recursive: true });

    const normalFile = join(workspace, "src", "hello.ts");
    const outsideFile = join(outside, "secret.txt");
    const stateToken = join(stateDir, "token");
    const homeStateToken = join(fakeHome, ".local", "state", "ovis", "token");
    const homeConfigDevices = join(fakeHome, ".config", "ovis-dev", "devices.json");
    const homeDotOvis = join(fakeHome, ".ovis", "session");
    const wsDevices = join(workspace, "devices.json");
    const wsToken = join(workspace, "token");
    const wsKey = join(workspace, "server.key");
    const wsEnv = join(workspace, ".env.local");
    const wsSsh = join(workspace, ".ssh", "id_rsa");
    const wsAws = join(workspace, ".aws", "credentials");
    const wsClaude = join(workspace, ".claude", ".credentials.json");
    const wsCodex = join(workspace, ".codex", "auth.json");
    const symlinkToToken = join(workspace, "src", "leak-token.txt");
    const symlinkToOutside = join(workspace, "src", "leak-outside.txt");
    const symlinkToEnv = join(workspace, "src", "leak-env.txt");

    writeFileSync(normalFile, "export const ok = true;\n");
    writeFileSync(outsideFile, "OUTSIDE_SECRET");
    writeFileSync(stateToken, "OVIS_STATE_TOKEN");
    writeFileSync(homeStateToken, "HOME_OVIS_TOKEN");
    writeFileSync(homeConfigDevices, "{}");
    writeFileSync(homeDotOvis, "session");
    writeFileSync(wsDevices, "{}");
    writeFileSync(wsToken, "WS_TOKEN");
    writeFileSync(wsKey, "PRIVATE_KEY");
    writeFileSync(wsEnv, "API_KEY=123");
    writeFileSync(wsSsh, "SSH_KEY");
    writeFileSync(wsAws, "AWS_SECRET");
    writeFileSync(wsClaude, "CLAUDE_CREDS");
    writeFileSync(wsCodex, "CODEX_AUTH");
    symlinkSync(stateToken, symlinkToToken);
    symlinkSync(outsideFile, symlinkToOutside);
    symlinkSync(wsEnv, symlinkToEnv);

    try {
      const env = { OVIS_STATE_DIR: stateDir, HOME: fakeHome };
      const canonicalRoots = validateAllowedRoots([workspace], { env, homeDir: fakeHome });
      const resolveFilePath = createLocalFileScopeResolver({ env, homeDir: fakeHome });
      const fetchedUrls: string[] = [];

      const transport: OvisTransport = {
        async fetch(path) {
          fetchedUrls.push(path);
          if (path.startsWith("/api/fs/file")) {
            return new Response("export const ok = true;\n", {
              status: 200,
              headers: { "content-type": "text/plain; charset=utf-8" },
            });
          }
          if (path.startsWith("/api/fs/stat")) {
            return Response.json({ path: realpathSync(normalFile), size: 24, kind: "file" });
          }
          if (path.startsWith("/api/workspace/diff/")) {
            return Response.json({ files: [] });
          }
          return Response.json({});
        },
        openSocket() {
          return new StubFapSocket();
        },
      };
      const client = createOvisClient({ transport });

      // Default readOnly without allowedRoots withholds files.{read,stat,diff}
      expect(listSurfaceEntries({ readOnly: true }).map((e) => e.name)).not.toContain("files.read");
      expect(listSurfaceEntries({ readOnly: true, allowedRoots: canonicalRoots }).map((e) => e.name)).toContain("files.read");

      // Fail closed if allowedRoots is passed without a realpath-backed resolver
      await expect(
        invokeSurface(client, "files.read", { path: normalFile }, { readOnly: true, allowedRoots: canonicalRoots }),
      ).rejects.toMatchObject({ code: "missing_file_scope_resolver" });

      // (a) Ovis state dirs / tokens denied (including even if fakeHome were somehow allowed)
      const deniedPaths = [
        stateToken,
        homeStateToken,
        homeConfigDevices,
        homeDotOvis,
        // (b) symlinks escaping workspace or targeting sensitive files
        symlinkToToken,
        symlinkToOutside,
        symlinkToEnv,
        // (c) ../ traversal, relative paths, and home-relative paths
        `${workspace}/../outside/secret.txt`,
        `${workspace}/src/../../outside/secret.txt`,
        "src/hello.ts",
        "../outside/secret.txt",
        "~/.local/state/ovis/token",
        // Sensitive credential files even directly inside allowed workspace root
        wsDevices,
        wsToken,
        wsKey,
        wsEnv,
        wsSsh,
        wsAws,
        wsClaude,
        wsCodex,
      ];
      for (const badPath of deniedPaths) {
        await expect(
          invokeSurface(
            client,
            "files.read",
            { path: badPath },
            { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
          ),
        ).rejects.toMatchObject({ kind: "forbidden" });
      }

      // Disallow paneId, render, remote machineId, and >4MiB maxBytes in scoped mode
      await expect(
        invokeSurface(
          client,
          "files.read",
          { path: normalFile, paneId: "w1:p1" },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ code: "file_scope_pane_forbidden" });
      await expect(
        invokeSurface(
          client,
          "files.read",
          { path: normalFile, render: true },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ code: "read_only" });
      await expect(
        invokeSurface(
          client,
          "files.read",
          { path: normalFile, machineId: "remote-pc" },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ code: "file_scope_remote_forbidden" });
      await expect(
        invokeSurface(
          client,
          "files.read",
          { path: normalFile, maxBytes: DEFAULT_MAX_FILE_READ_BYTES + 1 },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ code: "file_too_large" });

      // Zero host requests were made for any blocked attempt
      expect(fetchedUrls).toEqual([]);

      // (d) Normal file inside allowed workspace succeeds with canonical path
      const readRes = (await invokeSurface(
        client,
        "files.read",
        { path: normalFile },
        { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
      )) as { path: string; text: string };
      expect(readRes.text).toBe("export const ok = true;\n");
      expect(readRes.path).toBe(realpathSync(normalFile));

      const statRes = (await invokeSurface(
        client,
        "files.stat",
        { path: normalFile },
        { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
      )) as { kind: string };
      expect(statRes.kind).toBe("file");

      // files.diff succeeds for directory inside root + safe repo-relative path, rejects traversal/outside
      await invokeSurface(
        client,
        "files.diff",
        { directory: workspace, path: "src/hello.ts" },
        { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
      );
      await expect(
        invokeSurface(
          client,
          "files.diff",
          { directory: outside },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ kind: "forbidden" });
      await expect(
        invokeSurface(
          client,
          "files.diff",
          { directory: workspace, path: "../outside/secret.txt" },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ kind: "forbidden" });
      await expect(
        invokeSurface(
          client,
          "files.diff",
          { directory: workspace, path: ".env.local" },
          { readOnly: true, allowedRoots: canonicalRoots, resolveFilePath },
        ),
      ).rejects.toMatchObject({ code: "sensitive_path_denied" });

      // Refuses binding an Ovis state folder itself as an allowed root
      expect(() => validateAllowedRoots([stateDir], { env, homeDir: fakeHome })).toThrow();
      expect(() => validateAllowedRoots([join(fakeHome, ".local", "state", "ovis")], { env, homeDir: fakeHome })).toThrow();
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
