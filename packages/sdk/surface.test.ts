import { describe, expect, it } from "bun:test";
import {
  OVIS_SDK_SURFACE,
  type OvisTransport,
  type OvisWebSocketLike,
  createOvisClient,
  getSurfaceEntry,
  invokeSurface,
  listSurfaceEntries,
} from "./index.ts";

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
      "files.read",
      "files.search_conversation",
      "files.stat",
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
    // files.diff is not registered on the scoped surface.
    expect(getSurfaceEntry("files.diff")).toBeUndefined();
    // Scoped host file tools require workspaceId + relPath and never accept raw path, paneId, directory, or render.
    const readEntry = getSurfaceEntry("files.read");
    const statEntry = getSurfaceEntry("files.stat");
    expect(readEntry?.readOnly).toBe(true);
    expect(statEntry?.readOnly).toBe(true);
    expect(readEntry?.inputSchema.required).toEqual(["workspaceId", "relPath"]);
    expect(statEntry?.inputSchema.required).toEqual(["workspaceId", "relPath"]);
    for (const forbidden of ["path", "paneId", "directory", "render", "download"]) {
      expect(Object.hasOwn(readEntry!.inputSchema.properties, forbidden)).toBe(false);
      expect(Object.hasOwn(statEntry!.inputSchema.properties, forbidden)).toBe(false);
    }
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

    // Dispatches across categories + machineId scoping
    const panes = await invokeSurface(client, "terminals.list", { machineId: "m2" });
    expect(panes).toEqual([]);
    expect(seenPaths).toContain("/api/machines/m2/session/passive");

    const created = await invokeSurface(client, "agents.create", { harness: "codex" });
    expect(created).toEqual({ threadId: "th-9", result: { kind: "ok", thread: "th-9" } });

    const usageAccounts = await invokeSurface(client, "usage.accounts", {});
    expect(usageAccounts).toEqual({ accounts: [], removed: [] });
  });

  it("refuses read-only agent calls on a client with no read-mode link instead of using its operate link", async () => {
    const operateCalls: string[] = [];
    const agents = new Proxy({}, { get: (_target, op) => () => { operateCalls.push(String(op)); return Promise.resolve([]); } });
    // a structural client: domain APIs only, no fapLink
    const client = { agents, machines: {}, machine: () => ({}), terminals: {}, workspaces: {}, files: {}, usage: {} } as never;
    for (const tool of ["agents.list", "agents.read", "agents.harnesses"]) {
      await expect(invokeSurface(client, tool, tool === "agents.read" ? { threadId: "th-1" } : {}, { readOnly: true }))
        .rejects.toMatchObject({ kind: "unsupported", code: "read_link_required" });
    }
    expect(operateCalls).toEqual([]);
    // without read-only the ordinary agents API is used as before
    await invokeSurface(client, "agents.list", {});
    expect(operateCalls).toEqual(["list"]);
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

  it("exposes scoped files.{read,stat} in readOnly mode and rejects raw paths, traversal, and files.diff", async () => {
    const requests: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) {
        requests.push(path);
        if (path.startsWith("/api/fs/scoped/stat") || path.includes("/fs/scoped/stat")) {
          return new Response(JSON.stringify({ workspaceId: "ws-1", relPath: "src/app.ts", size: 11, isFile: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (path.startsWith("/api/fs/scoped/file") || path.includes("/fs/scoped/file")) {
          return new Response("hello world", {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "x-ovis-file-size": "11",
              "x-ovis-offset": "0",
              "x-ovis-truncated": "0",
            },
          });
        }
        return new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 });
      },
      openSocket() {
        return new StubFapSocket();
      },
    };

    await using client = createOvisClient({ transport });

    // Valid scoped calls work under readOnly: true (local and remote machineId).
    const st = await invokeSurface(client, "files.stat", { workspaceId: "ws-1", relPath: "src/app.ts" }, { readOnly: true });
    expect(st).toEqual({ workspaceId: "ws-1", relPath: "src/app.ts", size: 11, isFile: true });

    const rd = await invokeSurface(
      client,
      "files.read",
      { workspaceId: "ws-1", relPath: "src/app.ts", offset: 0, maxBytes: 1024, machineId: "pc-b" },
      { readOnly: true },
    );
    expect(rd).toMatchObject({
      workspaceId: "ws-1",
      relPath: "src/app.ts",
      size: 11,
      bytesRead: 11,
      offset: 0,
      truncated: false,
      encoding: "utf8",
      content: "hello world",
    });

    expect(requests).toEqual([
      "/api/fs/scoped/stat?workspace_id=ws-1&rel_path=src%2Fapp.ts",
      "/api/machines/pc-b/fs/scoped/file?workspace_id=ws-1&rel_path=src%2Fapp.ts&offset=0&max_bytes=1024",
    ]);

    const beforeInvalid = requests.length;
    // files.diff is not exposed on the surface.
    await expect(invokeSurface(client, "files.diff", { workspaceId: "ws-1" }, { readOnly: true })).rejects.toMatchObject({
      kind: "not_found",
      code: "unknown_tool",
    });
    // Raw paths, paneId, directory, render, traversal, and absolute relPath are refused with ZERO host calls!
    const badCalls: Array<[string, Record<string, unknown>]> = [
      ["files.read", { path: "/etc/passwd" }],
      ["files.read", { workspaceId: "ws-1", relPath: "a.txt", render: true }],
      ["files.read", { workspaceId: "ws-1", relPath: "../secret" }],
      ["files.read", { workspaceId: "ws-1", relPath: "/etc/passwd" }],
      ["files.stat", { path: "/etc/passwd" }],
      ["files.stat", { workspaceId: "ws-1", relPath: "C:secret.txt" }],
    ];
    for (const [tool, arg] of badCalls) {
      await expect(invokeSurface(client, tool, arg, { readOnly: true })).rejects.toMatchObject({ kind: "usage" });
    }
    expect(requests.length).toBe(beforeInvalid);
  });

  it("encodes mid-UTF-8 slices and non-NUL invalid UTF-8 bytes as base64 while preserving valid multi-byte UTF-8", async () => {
    const payloads: Record<string, { bytes: Uint8Array<ArrayBuffer>; size: number; truncated: string }> = {
      "mid-utf8.txt": { bytes: new Uint8Array([0xc3]), size: 2, truncated: "1" },
      "binary-no-nul.bin": { bytes: new Uint8Array([0xff, 0xfe]), size: 2, truncated: "0" },
      "nul.bin": { bytes: new Uint8Array([0x41, 0x00, 0x42]), size: 3, truncated: "0" },
      "multibyte.txt": { bytes: new TextEncoder().encode("café 한글"), size: 12, truncated: "0" },
    };
    const transport: OvisTransport = {
      async fetch(path) {
        const parsed = new URL(path, "http://127.0.0.1");
        const relPath = parsed.searchParams.get("rel_path") ?? "";
        const entry = payloads[relPath];
        if (!entry) {
          return new Response(JSON.stringify({ error: { code: "not_found", message: "missing" } }), { status: 404 });
        }
        return new Response(entry.bytes, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "x-ovis-file-size": String(entry.size),
            "x-ovis-offset": "0",
            "x-ovis-truncated": entry.truncated,
          },
        });
      },
      openSocket() {
        return new StubFapSocket();
      },
    };

    await using client = createOvisClient({ transport });

    const midUtf8 = await invokeSurface(
      client,
      "files.read",
      { workspaceId: "ws-1", relPath: "mid-utf8.txt", offset: 0, maxBytes: 1 },
      { readOnly: true },
    );
    expect(midUtf8).toMatchObject({
      encoding: "base64",
      content: "ww==",
      bytesRead: 1,
      size: 2,
      truncated: true,
    });

    const binaryNoNul = await invokeSurface(
      client,
      "files.read",
      { workspaceId: "ws-1", relPath: "binary-no-nul.bin" },
      { readOnly: true },
    );
    expect(binaryNoNul).toMatchObject({
      encoding: "base64",
      content: "//4=",
      bytesRead: 2,
      truncated: false,
    });

    const withNul = await invokeSurface(
      client,
      "files.read",
      { workspaceId: "ws-1", relPath: "nul.bin" },
      { readOnly: true },
    );
    expect(withNul).toMatchObject({
      encoding: "base64",
      content: "QQBC",
      bytesRead: 3,
      truncated: false,
    });

    const validUtf8 = await invokeSurface(
      client,
      "files.read",
      { workspaceId: "ws-1", relPath: "multibyte.txt" },
      { readOnly: true },
    );
    expect(validUtf8).toMatchObject({
      encoding: "utf8",
      content: "café 한글",
      bytesRead: 12,
      truncated: false,
    });
  });
});
