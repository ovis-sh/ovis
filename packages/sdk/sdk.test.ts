import { describe, expect, it } from "bun:test";
import { HcError, type HcTransport, encodeFrame } from "@ovis/hc/connection.ts";
import {
  OvisError,
  type OvisTransport,
  type OvisWebSocketLike,
  createHttpTransport,
  createOvisClient,
  encodeBase64,
  fapSocketPath,
  machinePath,
  openOvisEvents,
  toSafeErrorPayload,
  wsEventsPath,
} from "./index.ts";
import { connectLocalHc, fromHcError } from "./local.ts";

class MockSocket implements OvisWebSocketLike {
  readonly CONNECTING = 0 as const;
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readonly CLOSED = 3 as const;
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];
  closed = false;

  constructor(private readonly onSend?: (frame: Record<string, unknown>, socket: MockSocket) => void) {}

  open(): void {
    this.readyState = this.OPEN;
    this.onopen?.({});
  }

  receive(frame: object): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    const raw = typeof data === "string" ? data : new TextDecoder().decode(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(parsed);
    this.onSend?.(parsed, this);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === this.CLOSED) return;
    this.readyState = this.CLOSED;
    this.closed = true;
    this.onclose?.({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
  }
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createHttpTransport", () => {
  it("attaches Bearer or Device auth, Origin, and X-Herdr-Machine: 1 for machine paths", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seen.push({ url, headers: new Headers(init?.headers) });
      return jsonResp({ ok: true });
    }) as typeof fetch;

    const bearer = createHttpTransport({
      url: "https://host.example:4190",
      token: "tok-123",
      fetchImpl,
    });
    await bearer.fetch("/api/session");
    await bearer.fetch("/api/machines");
    await bearer.fetch("/api/machines/pc-1/session");

    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-123");
    expect(seen[0]?.headers.get("origin")).toBe("https://host.example:4190");
    expect(seen[0]?.headers.get("x-herdr-machine")).toBeNull();
    expect(seen[1]?.headers.get("x-herdr-machine")).toBe("1");
    expect(seen[2]?.headers.get("x-herdr-machine")).toBe("1");

    let wsArgs: { url: string; options: unknown } | undefined;
    class CapturingWs extends MockSocket {
      constructor(url: string, options?: unknown) {
        super();
        wsArgs = { url, options };
      }
    }

    const device = createHttpTransport({
      url: "http://127.0.0.1:4190",
      deviceToken: "dev-xyz",
      origin: "http://custom.origin",
      fetchImpl,
      WebSocketImpl: CapturingWs,
    });
    await device.fetch("/api/session");
    expect(seen[3]?.headers.get("authorization")).toBe("Device dev-xyz");
    expect(seen[3]?.headers.get("origin")).toBe("http://custom.origin");

    device.openSocket("/ws?machine_id=pc-1");
    expect(wsArgs?.url).toBe("ws://127.0.0.1:4190/ws?machine_id=pc-1");
    expect(wsArgs?.options).toEqual({
      headers: { Origin: "http://custom.origin", Authorization: "Device dev-xyz" },
    });
  });

  it("rejects conflicting auth, invalid URL (without leaking credentials), and non-loopback plaintext", () => {
    expect(() => createHttpTransport({ url: "ftp://bad" })).toThrow(OvisError);
    expect(() => createHttpTransport({ url: "not-a-url" })).toThrow(OvisError);
    try {
      createHttpTransport({ url: "http://user:SENTINEL_URL_PASS@bad host/?token=SENTINEL_URL_QUERY" });
      throw new Error("expected invalid URL to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OvisError);
      const serialized = JSON.stringify((error as OvisError).toJSON());
      expect(serialized).not.toContain("SENTINEL_URL_PASS");
      expect(serialized).not.toContain("SENTINEL_URL_QUERY");
      expect((error as OvisError).hint).toContain("http://127.0.0.1:7317");
    }
    expect(() => createHttpTransport({ url: "http://127.0.0.1:4190", token: "a", deviceToken: "b" })).toThrow(OvisError);

    // Non-loopback plaintext http:// is refused unless allowInsecureTransport: true
    expect(() => createHttpTransport({ url: "http://remote.example:7317" })).toThrow(/plaintext/);
    expect(() => createHttpTransport({ url: "http://remote.example:7317", allowInsecureTransport: true })).not.toThrow();
    expect(() => createHttpTransport({ url: "http://localhost:7317" })).not.toThrow();
    expect(() => createHttpTransport({ url: "http://[::1]:7317" })).not.toThrow();
  });

  it("binds credentials to the configured origin and enforces redirect: error on credentialed fetches", async () => {
    const seen: { url: string; init?: RequestInit | undefined }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seen.push({ url, init });
      return jsonResp({ ok: true });
    }) as typeof fetch;

    const wsSeen: { url: string; options: unknown }[] = [];
    class CapturingWs extends MockSocket {
      constructor(url: string, options?: unknown) {
        super();
        wsSeen.push({ url, options });
      }
    }

    const transport = createHttpTransport({
      url: "https://ovis.example:8443",
      token: "SENTINEL_ORIGIN_TOKEN",
      fetchImpl,
      WebSocketImpl: CapturingWs,
    });

    await transport.fetch("/api/machines");
    await transport.fetch("https://evil.example/api/machines");

    expect(new Headers(seen[0]?.init?.headers).get("authorization")).toBe("Bearer SENTINEL_ORIGIN_TOKEN");
    expect(seen[0]?.init?.redirect).toBe("error");

    expect(new Headers(seen[1]?.init?.headers).get("authorization")).toBeNull();
    expect(new Headers(seen[1]?.init?.headers).get("x-herdr-machine")).toBeNull();

    transport.openSocket("/ws/fap");
    transport.openSocket("https://evil.example/ws/fap");
    expect(wsSeen[0]?.options).toEqual({
      headers: { Origin: "https://ovis.example:8443", Authorization: "Bearer SENTINEL_ORIGIN_TOKEN" },
    });
    expect(wsSeen[1]?.options).toEqual({ headers: {} });

    // credentials a caller puts on the request itself get the same rules as a configured token
    const bare = createHttpTransport({ url: "https://ovis.example:8443", fetchImpl });
    await bare.fetch("/api/machines", { headers: { authorization: "Device SENTINEL_PER_REQUEST" } });
    expect(seen.at(-1)?.init?.redirect).toBe("error");
    const before = seen.length;
    expect(() => bare.fetch("https://evil.example/api/machines", { headers: { authorization: "Device SENTINEL_PER_REQUEST" } }))
      .toThrow(expect.objectContaining({ code: "credential_cross_origin" }));
    expect(seen.length).toBe(before);

    // a browser sends its cookies on a same-origin request by default: no redirect is followed with them
    await bare.fetch("/api/machines");
    expect(seen.at(-1)?.init?.redirect).toBe("error");
    await bare.fetch("/api/machines", { credentials: "omit" });
    expect(seen.at(-1)?.init?.redirect).toBeUndefined();
    // an anonymous request off the configured host (the page's own origin, say) sends no browser cookies
    await bare.fetch("https://page.example/api/session");
    expect(seen.at(-1)?.init?.credentials).toBe("omit");
  });

  it("reports a terminal refusal from the host through the safe output, never its own words", async () => {
    const transport: OvisTransport = {
      fetch: async () => jsonResp({ ok: true }),
      openSocket() {
        const ws = new MockSocket((frame, s) => {
          if (frame["type"] === "attach") {
            s.receive({ type: "error", code: "ghp_SENTINELCODE0123456789", message: "SENTINEL_PEER_TEXT", pane_id: "w1:p1" });
          }
        });
        queueMicrotask(() => {
          ws.open();
          ws.receive({ type: "features", features: ["submit", "pending-input"] });
        });
        return ws;
      },
    };
    const client = createOvisClient({ transport });
    const failed = await client.terminals.get("w1:p1").send("hi", { delivery: "queue" }).catch((caught: unknown) => caught);
    expect(failed).toBeInstanceOf(OvisError);
    const safe = JSON.stringify(toSafeErrorPayload(failed as OvisError));
    expect(safe).not.toContain("SENTINEL");
    expect(JSON.parse(safe)).toMatchObject({ code: "upstream_error", kind: "conflict" });
  });

  it("keeps operate and read FAP links isolated inside OvisClient", async () => {
    const openedPaths: string[] = [];
    const transport: OvisTransport = {
      fetch: async () => jsonResp({ ok: true }),
      openSocket(path) {
        openedPaths.push(path);
        const ws = new MockSocket((frame, s) => {
          if (frame["method"] === "hello") {
            const isRead = path.includes("mode=read");
            s.receive({
              jsonrpc: "2.0",
              id: frame["id"],
              result: {
                link: 1,
                wire: 1,
                ops: isRead ? ["thread_list", "thread_read", "harnesses"] : ["thread_list", "thread_create"],
                access: isRead ? "read" : "operate",
                preset_ceiling: "auto",
              },
            });
          }
        });
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using operateClient = createOvisClient({ transport });
    const opLink = operateClient.fapLink();
    const readLink = operateClient.fapLink(undefined, "read");
    expect(opLink).not.toBe(readLink);
    expect((await opLink.hello()).access).toBe("operate");
    expect((await readLink.hello()).access).toBe("read");
    expect(openedPaths).toEqual(["/ws/fap", "/ws/fap?mode=read"]);

    await using readOnlyClient = createOvisClient({ transport, fapMode: "read" });
    expect(() => readOnlyClient.fapLink(undefined, "operate")).toThrow(/read_only|operate/);
    expect((await readOnlyClient.fapLink().hello()).access).toBe("read");
  });

  it("validates machineId strictly against traversal, encoding, and control chars", () => {
    // an explicit empty id is invalid too, never silently the local host
    for (const bad of [".", "..", "a/b", "../x", "a\\b", "%2e%2e", "a%2fb", "a b", "a\x00b", ""]) {
      expect(() => machinePath("/api/session", bad)).toThrow(OvisError);
      expect(() => fapSocketPath(bad)).toThrow(OvisError);
      expect(() => wsEventsPath(bad)).toThrow(OvisError);
    }
    expect(machinePath("/api/session")).toBe("/api/session");
    expect(machinePath("/api/session", "local")).toBe("/api/session");
    const transport: OvisTransport = {
      fetch: async () => jsonResp({ ok: true }),
      openSocket: () => new MockSocket(),
    };
    const client = createOvisClient({ transport });
    for (const bad of ["", ".", "..", "a/b", "%2e%2e", "a b", "a\nb"]) {
      expect(() => client.machine(bad)).toThrow(OvisError);
      expect(() => client.fapLink(bad)).toThrow(OvisError);
      expect(() => client.machines.list({ verifySourceBoot: bad })).toThrow(OvisError);
    }
  });

  it("enforces maxBytes incrementally while streaming files.read and cancels the response stream", async () => {
    let pulls = 0;
    let cancelled = false;
    const chunk = new Uint8Array(64).fill(65);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls >= 50) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const transport: OvisTransport = {
      fetch: async () => new Response(stream, { status: 200, headers: { "content-type": "text/plain" } }),
      openSocket: () => new MockSocket(),
    };
    await using client = createOvisClient({ transport });
    await expect(client.files.read({ path: "/big.txt", maxBytes: 100 })).rejects.toMatchObject({
      kind: "usage",
      code: "file_too_large",
    });
    expect(cancelled).toBe(true);
    // Chunk 1 (64B) + chunk 2 (128B > 100B) triggers cancel; Web Streams default highWaterMark=1 may pre-pull 1 chunk ahead.
    expect(pulls).toBeLessThanOrEqual(3);
  });

  it("routes passive terminals.list and workspaces.list to /api/session/passive and forwards AbortSignal", async () => {
    const calls: { path: string; signal: AbortSignal | null | undefined }[] = [];
    const transport: OvisTransport = {
      fetch: async (path, init) => {
        calls.push({ path, signal: init?.signal });
        if (init?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        return jsonResp({
          snapshot: { protocol: 22, version: "1.0", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] },
        });
      },
      openSocket: () => new MockSocket(),
    };

    await using client = createOvisClient({ transport });
    const c1 = new AbortController();
    const c2 = new AbortController();
    c2.abort();

    await client.terminals.list({ signal: c1.signal });
    await client.workspaces.list({ passive: true, signal: c1.signal });
    await client.terminals.list({ passive: false });
    expect(calls.map((c) => c.path)).toEqual(["/api/session/passive", "/api/session/passive", "/api/session"]);
    expect(calls[0]?.signal).toBe(c1.signal);
    expect(calls[1]?.signal).toBe(c1.signal);

    await expect(client.workspaces.list({ signal: c2.signal })).rejects.toMatchObject({
      kind: "timeout",
      code: "aborted",
    });
    expect(calls[3]?.signal).toBe(c2.signal);
  });
});

describe("createOvisClient domain APIs", () => {
  it("routes agents, terminals, workspaces, files, usage, and machine-scoped calls", async () => {
    const requests: { method: string; path: string; body?: unknown }[] = [];
    const socketPaths: string[] = [];
    const fapOps: { op: string; params: unknown }[] = [];
    let activeFapSocket: MockSocket | undefined;

    const transport: OvisTransport = {
      async fetch(path, init) {
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        requests.push({ method, path, body });

        if (path === "/api/machines") {
          return jsonResp({ machines: [{ id: "local", name: "Local", kind: "local", enabled: true, state: "connected", error: null }] });
        }
        if (
          path === "/api/session/passive" ||
          path === "/api/session" ||
          path.endsWith("/session") ||
          path.endsWith("/session/passive")
        ) {
          return jsonResp({
            snapshot: {
              protocol: 22,
              version: "1.0",
              workspaces: [{ workspace_id: "w1", label: "main", number: 1, focused: true, active_tab_id: "t1", tab_count: 1, pane_count: 1, agent_status: "idle" }],
              tabs: [],
              panes: [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", terminal_id: "term1", focused: true, agent_status: "idle", revision: 1 }],
              agents: [],
              layouts: [],
            },
          });
        }
        if (path.startsWith("/api/pane/read")) {
          return jsonResp({ read: { pane_id: "p1", tab_id: "t1", workspace_id: "w1", source: "visible", format: "text", revision: 2, truncated: false, text: "$ ready\n" } });
        }
        if (path === "/api/pane/input" || path === "/api/pane/keys" || path === "/api/pane/rename" || path === "/api/pane/close") {
          return jsonResp({ ok: true });
        }
        if (path === "/api/pane/resize") {
          return jsonResp({ ok: true, changed: true, reason: null });
        }
        if (path === "/api/pane/split") {
          return jsonResp({ ok: true, pane: { pane_id: "p2", tab_id: "t1", workspace_id: "w1", terminal_id: "term2", focused: false, agent_status: "idle", revision: 1 } });
        }
        if (path === "/api/workspace/create" || path === "/api/tab/create") {
          return jsonResp({ workspace_id: "w2", pane_id: "p3", agent_started: false });
        }
        if (path === "/api/workspace/rename" || path === "/api/workspace/close") {
          return jsonResp({ ok: true });
        }
        if (path.startsWith("/api/worktree/list")) {
          return jsonResp({ source: { repo_key: "r", repo_name: "ovis", repo_root: "/repo", source_checkout_path: "/repo", source_workspace_id: "w1" }, worktrees: [] });
        }
        if (path === "/api/worktree/create") {
          return jsonResp({ workspace_id: "w3", pane_id: "p4", already_open: false, path: "/wt/feat", branch: "feat" });
        }
        if (path === "/api/worktree/remove") {
          return jsonResp({ ok: true, path: "/wt/feat", forced: false });
        }
        if (path.startsWith("/api/fs/scoped/file") || path.startsWith("/api/machines/east-1/fs/scoped/file")) {
          return new Response("scoped", {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "x-ovis-file-size": "12",
              "x-ovis-offset": "0",
              "x-ovis-truncated": "1",
            },
          });
        }
        if (path.startsWith("/api/fs/scoped/stat") || path.startsWith("/api/machines/east-1/fs/scoped/stat")) {
          return jsonResp({ workspaceId: "w1", relPath: "src/a.ts", size: 12, isFile: true });
        }
        if (path.startsWith("/api/fs/file")) {
          return new Response("hello file", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        if (path.startsWith("/api/fs/stat")) {
          return jsonResp({ path: "/repo/a.ts", name: "a.ts", size: 10, modified: "2026-12-11T00:00:00Z", mime: "text/plain", kind: "text" });
        }
        if (path.startsWith("/api/workspace/diff/files")) {
          return jsonResp({ repository: { root: "/repo", branch: "main", head: "abc", detached: false, unborn: false }, scope: "workspace", base: null, head: null, comparison: null, files: [], total: 0, truncated: false, limits: { max_files: 100, max_list_bytes: 10000 } });
        }
        if (path.startsWith("/api/workspace/diff/file")) {
          return jsonResp({ repository: { root: "/repo", branch: "main", head: "abc", detached: false, unborn: false }, scope: "workspace", base: null, head: null, comparison: null, file: { path: "a.ts", old_path: null, status: "modified", additions: 1, deletions: 0, binary: false }, patch: "diff --git a/a.ts b/a.ts", unavailable: null, truncated: false, limits: { max_patch_bytes: 10000, context_lines: 3 } });
        }
        if (path.startsWith("/api/pane/conversation/search")) {
          return jsonResp({ matches: [], cursor: null });
        }
        if (path === "/api/pane/image") {
          return jsonResp({ ok: true, path: "/tmp/img.png" });
        }
        if (path.startsWith("/api/usage/accounts")) {
          return new Response(null, { status: 204 });
        }
        if (path.startsWith("/api/usage")) {
          return jsonResp({
            server_time: "2026-12-11T00:00:00Z",
            providers: [{ id: "claude", key: "claude:u1", account: "a@b.com", plan: "max", windows: [], problem: null, checked_at: "2026-12-11T00:00:00Z" }],
            removed: [{ id: "codex", key: "codex:u2", account: "c@d.com", plan: "pro", windows: [], problem: null, checked_at: null }],
          });
        }
        return jsonResp({ error: { code: "not_found", message: `Unhandled ${path}` } }, 404);
      },
      openSocket(path) {
        socketPaths.push(path);
        const ws = new MockSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({
              jsonrpc: "2.0",
              id: frame["id"],
              result: {
                link: 1,
                wire: 1,
                vocabularies: [1, 2],
                ops: [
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
                access: "operate",
                preset_ceiling: "auto",
              },
            });
          } else if (frame["method"] === "call") {
            const params = frame["params"] as { op: string; params: Record<string, unknown> };
            fapOps.push({ op: params.op, params: params.params });
            if (params.op === "thread_create") {
              s.receive({ jsonrpc: "2.0", id: frame["id"], result: { kind: "ok", thread: { thread: "th-1" } } });
            } else if (params.op === "thread_send") {
              s.receive({ jsonrpc: "2.0", id: frame["id"], result: { kind: "ok", turn_id: "turn-99" } });
              if (activeFapSocket !== undefined && subIdForStream > 0) {
                activeFapSocket.receive({
                  jsonrpc: "2.0",
                  method: "event",
                  params: { sub: subIdForStream, event: { kind: "assistant", seq: 1, turn_id: "turn-99", at: "2026-12-11T00:00:00Z", text: "hi!" } },
                });
                activeFapSocket.receive({
                  jsonrpc: "2.0",
                  method: "event",
                  params: { sub: subIdForStream, event: { kind: "turn_ended", seq: 2, turn_id: "turn-99", at: "2026-12-11T00:00:01Z", status: "success", response: "hi!" } },
                });
              }
            } else {
              s.receive({ jsonrpc: "2.0", id: frame["id"], result: { kind: "ok", op: params.op } });
            }
          } else if (frame["method"] === "subscribe") {
            subIdForStream = frame["id"] as number;
            s.receive({ jsonrpc: "2.0", id: subIdForStream, result: { sub: subIdForStream } });
            s.receive({ jsonrpc: "2.0", method: "event", params: { sub: subIdForStream, event: { kind: "cursor", seq: 0 } } });
          }
        });
        let subIdForStream = 0;
        activeFapSocket = ws;
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });

    // Machines
    const roster = await client.machines.list();
    expect(roster.machines.length).toBe(1);

    // Agents + ThreadHandle + sendAndStream
    await client.agents.harnesses({ account: true, refresh: false });
    await client.agents.models({ harness: "codex", refresh: true });
    await client.agents.list({ all_scope: true, state: ["running", "idle"] });
    await client.agents.sessions({ harness: "codex", cwd: "/repo", cursor: "p1", surface: "app-server" });
    const { thread } = await client.agents.create({
      harness: "codex",
      cwd: "/repo",
      permission_preset: "auto",
      reasoning: "medium",
      requests: "wait",
      name: "demo",
      idempotency_key: "create-1",
    });
    expect(thread.id).toBe("th-1");
    await thread.read({ cursor: "c1", max_bytes: 8192, wait_ms: 500, limit: 25, view: "full" });
    await thread.interrupt({ turn_id: "t0" });
    await thread.retract({ turn_id: "t1", idempotency_key: "ret-1" });
    await thread.setModel("gpt-5", { provider: "openai", idempotency_key: "mod-1" });
    await thread.setReasoning("medium", { scope: "session", idempotency_key: "rsn-1" });
    await thread.getConfig({ all_scope: true });
    await thread.setConfig("sandbox_mode", "workspace-write");
    await thread.setConfig("auto_approve", null);
    await thread.rename("Renamed", { alias: "rn", idempotency_key: "ren-1" });
    await thread.answerRequest("req-1", { approved: true }, { option_id: "allow", comment: "ok", digest: "sha256:abc" });
    await thread.cancelEntity("ent-1", "subagent");

    const streamed: string[] = [];
    for await (const ev of thread.sendAndStream({
      message: "hello",
      delivery: "steer",
      expected_turn_id: "turn-0",
      idempotency_key: "send-1",
    })) {
      streamed.push(ev.kind);
    }
    expect(streamed).toEqual(["cursor", "assistant", "turn_ended"]);

    await thread.close({ graceful: true, wait_ms: 1000 });

    // Assert exact upstream FAP wire payloads for all ops
    expect(fapOps).toEqual([
      { op: "harnesses", params: { account: true, refresh: false } },
      { op: "models", params: { harness: "codex", refresh: true } },
      { op: "thread_list", params: { all_scope: true, state: ["running", "idle"] } },
      { op: "sessions", params: { harness: "codex", cwd: "/repo", cursor: "p1", surface: "app-server" } },
      {
        op: "thread_create",
        params: {
          harness: "codex",
          cwd: "/repo",
          permission_preset: "auto",
          reasoning: "medium",
          requests: "wait",
          name: "demo",
          idempotency_key: "create-1",
        },
      },
      {
        op: "thread_read",
        params: { thread: "th-1", cursor: "c1", max_bytes: 8192, wait_ms: 500, limit: 25, view: "full" },
      },
      { op: "thread_interrupt", params: { thread: "th-1", turn_id: "t0" } },
      { op: "thread_retract", params: { thread: "th-1", idempotency_key: "ret-1", turn_id: "t1" } },
      { op: "thread_set_model", params: { thread: "th-1", idempotency_key: "mod-1", model: "gpt-5", provider: "openai" } },
      { op: "thread_set_reasoning", params: { thread: "th-1", idempotency_key: "rsn-1", level: "medium", scope: "session" } },
      { op: "thread_config_get", params: { thread: "th-1", all_scope: true } },
      { op: "thread_config_set", params: { thread: "th-1", config_id: "sandbox_mode", value: "workspace-write" } },
      { op: "thread_config_set", params: { thread: "th-1", config_id: "auto_approve", value: null } },
      { op: "thread_rename", params: { thread: "th-1", idempotency_key: "ren-1", name: "Renamed", alias: "rn" } },
      {
        op: "request_answer",
        params: {
          thread: "th-1",
          request_id: "req-1",
          option_id: "allow",
          answer: { approved: true },
          comment: "ok",
          digest: "sha256:abc",
        },
      },
      { op: "entity_cancel", params: { thread: "th-1", entity: "subagent", entity_id: "ent-1" } },
      {
        op: "thread_send",
        params: {
          thread: "th-1",
          message: "hello",
          delivery: "steer",
          expected_turn_id: "turn-0",
          idempotency_key: "send-1",
        },
      },
      { op: "thread_close", params: { thread: "th-1", graceful: true, wait_ms: 1000 } },
    ]);

    // Terminals (including expect match & mismatch & force)
    const panes = await client.terminals.list();
    expect(panes[0]?.pane_id).toBe("p1");
    const term = client.terminals.get("p1");
    await term.send("ls", { expect: "ready", key: "enter" });
    await expect(term.send("rm", { expect: "NOPE" })).rejects.toMatchObject({ kind: "conflict", code: "expect_mismatch" });
    await term.send("forced", { expect: "NOPE", force: true });
    await term.interrupt();
    await term.resize("right", { amount: 0.2 });
    await term.rename("Shell");
    await term.close();

    // Workspaces & worktrees
    const wss = await client.workspaces.list();
    expect(wss[0]?.workspace_id).toBe("w1");
    await client.workspaces.create({ label: "New" });
    await client.workspaces.rename("w1", "Main");
    await client.workspaces.createTab("w1", { label: "Tab 2" });
    await client.workspaces.split("p1", "right", { focus: true });
    await client.workspaces.worktrees.list("w1");
    await client.workspaces.worktrees.create({ workspaceId: "w1", branch: "feat" });
    await client.workspaces.worktrees.remove("w1", { force: false });
    await client.workspaces.close("w1");

    // Files
    const file = await client.files.read({ path: "/repo/a.ts", paneId: "p1" });
    expect(file.text()).toBe("hello file");
    const scopedReadRes = await client.files.read({ workspaceId: "w1", relPath: "src/a.ts", offset: 0, maxBytes: 6, machineId: "east-1" });
    expect(scopedReadRes.text()).toBe("scoped");
    expect(scopedReadRes.truncated).toBe(true);
    expect(scopedReadRes.size).toBe(12);
    const scopedStatRes = await client.files.stat({ workspaceId: "w1", relPath: "src/a.ts", machineId: "east-1" });
    expect(scopedStatRes).toEqual({ workspaceId: "w1", relPath: "src/a.ts", size: 12, isFile: true });
    const stat = await client.files.stat({ path: "/repo/a.ts" });
    expect(stat.name).toBe("a.ts");
    const diffList = await client.files.diff({ paneId: "p1" });
    expect("files" in diffList).toBe(true);
    const diffPatch = await client.files.diff({ paneId: "p1", path: "a.ts" });
    expect("patch" in diffPatch).toBe(true);
    await client.files.searchConversation({ paneId: "p1", query: "hello" });
    const uploaded = await client.files.uploadImage({
      paneId: "p1",
      contentType: "image/png",
      data: new Uint8Array([1, 2, 3]),
      name: "shot.png",
    });
    expect(uploaded.path).toBe("/tmp/img.png");
    expect(encodeBase64(new Uint8Array([104, 105]))).toBe("aGk=");

    // Usage
    const quotas = await client.usage.quotas({ refresh: true, providers: ["claude"] });
    expect(quotas.providers.length).toBe(1);
    const accounts = await client.usage.accounts();
    expect(accounts.accounts.length).toBe(1);
    expect(accounts.removed.length).toBe(1);
    await client.usage.removeAccount("claude:u1");
    await client.usage.restoreAccount("codex:u2");

    // Machine-scoped client routes HTTP through /api/machines/:id/... and refuses remote FAP cleanly
    const remote = client.machine("east-1");
    await remote.terminals.list();
    // a remote PC's passive roster goes through the proxy's passive route, never the active one with a query
    expect(requests.some((r) => r.path === "/api/machines/east-1/session/passive")).toBe(true);
    expect(requests.some((r) => r.path.startsWith("/api/machines/east-1/session?"))).toBe(false);
    await expect(remote.agents.harnesses()).rejects.toMatchObject({
      kind: "unsupported",
      code: "remote_fap_unsupported",
    });
    expect(socketPaths).toEqual(["/ws/fap"]);
    expect(fapOps.length).toBeGreaterThanOrEqual(18);
  });

  it("rejects deprecated/invalid FAP option keys and missing required parameters client-side", async () => {
    const transport: OvisTransport = {
      fetch: async () => jsonResp({ ok: true }),
      openSocket: () => new MockSocket(),
    };
    await using client = createOvisClient({ transport });
    const thread = client.agents.get("th-validate");

    // Deprecated keys rejected via assertKnownKeys
    expect(() => client.agents.list({ limit: 5 } as never)).toThrow(OvisError);
    expect(() => client.agents.list({ all: true } as never)).toThrow(OvisError);
    await expect(client.agents.create({ preset: "auto" } as never)).rejects.toBeInstanceOf(OvisError);
    expect(() => thread.read({ from_seq: 1, tail: 5, turns: 2 } as never)).toThrow(OvisError);
    await expect(thread.send({ message: "hi", steer: true } as never)).rejects.toBeInstanceOf(OvisError);
    await expect(thread.send({ message: "hi", expected_turn: "t1" } as never)).rejects.toBeInstanceOf(OvisError);
    expect(() => thread.setModel("gpt-5", { reasoning: "high" } as never)).toThrow(OvisError);
    expect(() => client.agents.sessions({ harness: "codex", limit: 10 } as never)).toThrow(OvisError);

    // Missing required fields rejected
    expect(() => client.agents.models({} as never)).toThrow(OvisError);
    expect(() => client.agents.sessions({} as never)).toThrow(OvisError);
    expect(() => thread.retract({} as never)).toThrow(OvisError);
    expect(() => thread.cancelEntity("ent-1", "bogus" as never)).toThrow(OvisError);
    expect(() => thread.setConfig("opt", { nested: true } as never)).toThrow(OvisError);
  });

  it("sendAndStream ignores pre-send idle emitted before thread_send settles", async () => {
    const transport: OvisTransport = {
      fetch: async () => jsonResp({ ok: true }),
      openSocket() {
        let subId = 0;
        const ws = new MockSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({
              jsonrpc: "2.0",
              id: frame["id"],
              result: {
                link: 1,
                wire: 1,
                vocabularies: [1, 2],
                ops: ["thread_send"],
                access: "operate",
                preset_ceiling: "auto",
              },
            });
          } else if (frame["method"] === "subscribe") {
            subId = frame["id"] as number;
            s.receive({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
            // Simulate an idle thread emitting cursor + initial idle before thread_send completes.
            s.receive({ jsonrpc: "2.0", method: "event", params: { sub: subId, event: { kind: "cursor", seq: 0 } } });
            s.receive({ jsonrpc: "2.0", method: "event", params: { sub: subId, event: { kind: "idle" } } });
          } else if (frame["method"] === "call") {
            const params = frame["params"] as { op: string };
            if (params.op === "thread_send") {
              s.receive({ jsonrpc: "2.0", id: frame["id"], result: { kind: "ok", turn_id: "turn-2" } });
              s.receive({
                jsonrpc: "2.0",
                method: "event",
                params: { sub: subId, event: { kind: "assistant", seq: 1, turn_id: "turn-2", at: "2026-12-11T00:00:00Z", text: "after idle" } },
              });
              s.receive({
                jsonrpc: "2.0",
                method: "event",
                params: { sub: subId, event: { kind: "turn_ended", seq: 2, turn_id: "turn-2", at: "2026-12-11T00:00:01Z", status: "success", response: "after idle" } },
              });
            }
          }
        });
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });
    const events: string[] = [];
    for await (const ev of client.agents.get("th-idle").sendAndStream("wake up")) {
      events.push(ev.kind);
    }
    expect(events).toEqual(["cursor", "assistant", "turn_ended"]);
  });

  it("machines.fanout bounds concurrency, enforces per-item timeouts, and skips items after abort", async () => {
    const transport: OvisTransport = {
      fetch: async () => jsonResp({ ok: true }),
      openSocket: () => new MockSocket(),
    };
    await using client = createOvisClient({ transport });

    let active = 0;
    let peak = 0;
    const res = await client.machines.fanout(
      ["m1", "m2", "m3", "m4", "m5"],
      async (_machine, id, signal) => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          if (id === "m2") throw new OvisError({ kind: "unreachable", code: "offline", message: "Down" });
          if (id === "m3") {
            return await new Promise<string>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          }
          await Promise.resolve();
          return `ok:${id}`;
        } finally {
          active -= 1;
        }
      },
      { concurrency: 2, timeoutMs: 25 },
    );

    expect(peak).toBeLessThanOrEqual(2);
    expect(res.fulfilled.map((f) => f.id).sort()).toEqual(["m1", "m4", "m5"]);
    expect(res.rejected.map((r) => ({ id: r.id, kind: r.error.kind })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "m2", kind: "unreachable" },
      { id: "m3", kind: "timeout" },
    ]);
    expect(res.skipped).toEqual([]);

    // Aborting mid-fanout places remaining unstarted items in skipped.
    const abort = new AbortController();
    const aborted = await client.machines.fanout(
      ["a", "b", "c"],
      async (_machine, id) => {
        if (id === "a") abort.abort();
        return id;
      },
      { concurrency: 1, signal: abort.signal },
    );
    expect(aborted.fulfilled.map((x) => x.id)).toEqual(["a"]);
    expect(aborted.skipped.map((x) => x.id)).toEqual(["b", "c"]);
  });

  it("openOvisEvents is snapshot-first, collapses overflow to missed + resync, and aborts cleanly", async () => {
    let ws!: MockSocket;
    let resyncCalls = 0;
    let markResyncStarted: (() => void) | undefined;
    const resyncStarted = new Promise<void>((resolve) => {
      markResyncStarted = resolve;
    });

    const transport: OvisTransport = {
      async fetch(path) {
        if (path === "/api/session/passive") {
          resyncCalls += 1;
          markResyncStarted?.();
          return jsonResp({
            snapshot: { protocol: 22, version: "resynced", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] },
          });
        }
        return jsonResp({}, 404);
      },
      openSocket() {
        ws = new MockSocket();
        queueMicrotask(() => {
          ws.open();
          // Send features and an early frame BEFORE snapshot to verify snapshot-first ordering.
          ws.receive({ type: "features", features: ["ping"], connection: "conn-1" });
          ws.receive({ type: "pane-status", pane_id: "p1", agent_status: "working" });
          ws.receive({
            type: "snapshot",
            snapshot: { protocol: 22, version: "initial", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] },
          });
        });
        return ws;
      },
    };

    const controller = new AbortController();
    await using stream = openOvisEvents(transport, undefined, { maxQueue: 2, signal: controller.signal });
    const iter = stream[Symbol.asyncIterator]();

    const first = await iter.next();
    expect(first.done).toBe(false);
    expect(first.value?.kind).toBe("snapshot");
    if (first.value?.kind === "snapshot") {
      expect(first.value.snapshot.version).toBe("initial");
      expect(first.value.connection).toBe("conn-1");
    }

    const second = await iter.next();
    expect(second.value?.kind).toBe("frame");

    // Overflow the bounded queue (maxQueue=2) while consumer isn't reading.
    ws.receive({ type: "session-changed" });
    ws.receive({ type: "session-changed" });
    ws.receive({ type: "session-changed" });
    await resyncStarted;

    const missed = await iter.next();
    expect(missed.value).toEqual({ kind: "missed", dropped: 3 });

    const resynced = await iter.next();
    expect(resynced.value?.kind).toBe("snapshot");
    if (resynced.value?.kind === "snapshot") {
      expect(resynced.value.snapshot.version).toBe("resynced");
    }
    expect(resyncCalls).toBe(1);

    controller.abort();
    const ended = await iter.next();
    expect(ended.done).toBe(true);
    expect(ws.closed).toBe(true);
  });

  it("openOvisEvents ends with a typed error when the resync snapshot cannot be read, and fetches it once", async () => {
    // the stream closing its socket is the signal that the failed resync was handled
    class WatchedSocket extends MockSocket {
      readonly gone = Promise.withResolvers<void>();
      override close(code?: number, reason?: string): void {
        super.close(code, reason);
        this.gone.resolve();
      }
    }
    let ws!: WatchedSocket;
    let resyncCalls = 0;
    const transport: OvisTransport = {
      async fetch(path) {
        resyncCalls += 1;
        // an older host has no passive roster route
        return jsonResp({ error: { code: "not_found", message: `unknown endpoint ${path}` } }, 404);
      },
      openSocket() {
        ws = new WatchedSocket();
        queueMicrotask(() => {
          ws.open();
          ws.receive({ type: "snapshot", snapshot: { protocol: 22, version: "initial", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] } });
        });
        return ws;
      },
    };
    await using stream = openOvisEvents(transport, undefined, { maxQueue: 2 });
    const iter = stream[Symbol.asyncIterator]();
    expect((await iter.next()).value?.kind).toBe("snapshot");

    // overflow while the consumer is not reading
    for (let i = 0; i < 3; i += 1) ws.receive({ type: "session-changed" });
    await ws.gone.promise;
    // a second burst after the failure starts no further fetch
    for (let i = 0; i < 3; i += 1) ws.receive({ type: "session-changed" });

    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 3 });
    const failed = await iter.next().catch((caught: unknown) => caught);
    expect(failed).toBeInstanceOf(OvisError);
    expect((failed as OvisError).code).toBe("resync_failed");
    expect(resyncCalls).toBe(1);
    expect(ws.closed).toBe(true);
    // the stream stays ended
    expect((await iter.next()).done).toBe(true);
  });
});

describe("connectLocalHc (@ovis/sdk/local)", () => {
  it("completes framed hello and calls hc RPCs over an injected transport", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    let resolveExited!: () => void;
    const exited = new Promise<void>((r) => {
      resolveExited = r;
    });

    const mockTransport: HcTransport = {
      readable,
      exited,
      kill() {
        try {
          controller.close();
        } catch {
          // already closed
        }
        resolveExited();
      },
      write(bytes) {
        const text = decoder.decode(bytes);
        if (text.includes('"method":"hello"')) {
          controller.enqueue(
            encoder.encode(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                result: {
                  generation: 1,
                  framed: true,
                  version: "0.1.23",
                  core: { id: "core-1", name: "local" },
                  methods: ["doc.get"],
                  features: [],
                },
              })}\n`,
            ),
          );
          return;
        }
        // Framed JSON-RPC request on channel 0: 9-byte header + JSON payload.
        const payload = JSON.parse(decoder.decode(bytes.subarray(9))) as { id: number; method: string };
        const reply = JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { value: null, version: 1 } });
        controller.enqueue(encodeFrame(0, 0, reply));
      },
    };

    await using hc = await connectLocalHc({
      socketPath: "/tmp/fake-hc.sock",
      connect: async () => mockTransport,
    });
    const hello = await hc.hello();
    expect(hello.core.id).toBe("core-1");
    const doc = await hc.call("doc.get", { name: "layout" });
    expect(doc).toEqual({ value: null, version: 1 });
  });

  it("maps HcError kinds into OvisError and validates named local sessions via plainSession rules", async () => {
    expect(fromHcError(new HcError("no_core", "missing")).kind).toBe("unreachable");
    expect(fromHcError(new HcError("live_core_refused", "test guard")).kind).toBe("forbidden");
    expect(fromHcError(new HcError("not_found", "no pane")).kind).toBe("not_found");
    expect(fromHcError(new HcError("timeout", "slow")).kind).toBe("timeout");

    for (const badSession of ["", ".", "..", "../evil", "a/b", "a\\b", "has space", "a".repeat(65)]) {
      await expect(connectLocalHc({ session: badSession })).rejects.toMatchObject({
        kind: "usage",
        code: "invalid_session",
      });
    }

    // an empty socket override counts as none, so the environment's session name builds the path: it is checked
    for (const HC_SOCKET of ["", "  "]) {
      await expect(connectLocalHc({ env: { HC_SOCKET, HC_SESSION: "../evil" } })).rejects.toMatchObject({
        kind: "usage",
        code: "invalid_session",
      });
    }
  });

  it("throws invalid_response when scoped files.read lacks valid size/offset metadata and Content-Range, and preserves origin/main files.diff comparison query fields", async () => {
    const requestedUrls: string[] = [];
    const transport: OvisTransport = {
      fetch: async (path) => {
        requestedUrls.push(path);
        if (path.startsWith("/api/fs/scoped/file") && path.includes("missing.txt")) {
          return new Response("hello", {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          });
        }
        if (path.startsWith("/api/fs/scoped/file") && path.includes("range-only.txt")) {
          return new Response("45678", {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-range": "bytes 4-8/20",
            },
          });
        }
        if (path.startsWith("/api/fs/scoped/file") && path.includes("empty-eof.txt")) {
          return new Response("", {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-range": "bytes */20",
            },
          });
        }
        if (path.startsWith("/api/workspace/diff/file")) {
          return jsonResp({
            path: "a.ts",
            status: "modified",
            binary: false,
            truncated: false,
            patch: "@@ -1 +1 @@\n-a\n+b\n",
          });
        }
        return jsonResp({ ok: true });
      },
      openSocket: () => new MockSocket(),
    };

    await using client = createOvisClient({ transport });

    // 1. Missing both x-ovis-* and Content-Range MUST throw invalid_response (never default to 0/0/false).
    await expect(
      client.files.read({ workspaceId: "w1", relPath: "missing.txt" }),
    ).rejects.toMatchObject({
      code: "invalid_response",
    });

    // 2. Content-Range fallback preserves exact size/offset/truncated for both non-empty and empty slices.
    const partial = await client.files.read({ workspaceId: "w1", relPath: "range-only.txt", offset: 4, maxBytes: 5 });
    expect(partial.text()).toBe("45678");
    expect(partial.size).toBe(20);
    expect(partial.offset).toBe(4);
    expect(partial.truncated).toBe(true);

    const eof = await client.files.read({ workspaceId: "w1", relPath: "empty-eof.txt", offset: 20, maxBytes: 5 });
    expect(eof.bytesRead).toBe(0);
    expect(eof.size).toBe(20);
    expect(eof.offset).toBe(20);
    expect(eof.truncated).toBe(false);

    // 3. files.diff comparison preserves origin/main's four explicit query params (never JSON comparison).
    await client.files.diff({
      paneId: "p1",
      path: "a.ts",
      comparison: {
        repository_root: "/repo",
        head_oid: "head123",
        base_oid: "base456",
        merge_base_oid: "merge789",
      },
    });
    const diffReq = requestedUrls.find((u) => u.startsWith("/api/workspace/diff/file"));
    expect(diffReq).toBeDefined();
    const diffParams = new URL(`http://local${diffReq!}`).searchParams;
    expect(diffParams.get("repository_root")).toBe("/repo");
    expect(diffParams.get("head_oid")).toBe("head123");
    expect(diffParams.get("base_oid")).toBe("base456");
    expect(diffParams.get("merge_base_oid")).toBe("merge789");
    expect(diffParams.get("comparison")).toBeNull();
  });
});
