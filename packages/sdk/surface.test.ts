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
            ops: ["harnesses", "models", "thread_list", "thread_create", "thread_read", "thread_send", "sessions"],
            access: "operate",
            preset_ceiling: "auto",
          },
        }),
      });
    } else if (frame.method === "call") {
      const op = frame.params?.op;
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
    expect(seenPaths).toContain("/api/machines/m2/session");

    const created = await invokeSurface(client, "agents.create", { harness: "codex" });
    expect(created).toEqual({ threadId: "th-9", result: { kind: "ok", thread: "th-9" } });

    const readText = await invokeSurface(client, "files.read", { path: "/tmp/a.txt" });
    expect(readText).toEqual({ path: "/tmp/a.txt", contentType: "text/plain", size: 3, text: "abc" });

    const usageAccounts = await invokeSurface(client, "usage.accounts", {});
    expect(usageAccounts).toEqual({ accounts: [], removed: [] });
  });

  it("includes direction in agents.open_in_terminal schema and forwards remote handoff options", async () => {
    const entry = getSurfaceEntry("agents.open_in_terminal");
    expect(entry?.inputSchema.properties["direction"]).toEqual({ type: "string", enum: ["right", "down"] });

    const requests: { path: string; body: unknown }[] = [];
    const transport: OvisTransport = {
      async fetch(path, init) {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        requests.push({ path, body });
        return new Response(
          JSON.stringify({ ok: true, workspaceId: "w1", tabId: "t1", paneId: "p2", mode: "auto" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
      openSocket() {
        const ws = new StubFapSocket();
        queueMicrotask(() => ws.open());
        return ws;
      },
    };

    await using client = createOvisClient({ transport });
    const res = await invokeSurface(client, "agents.open_in_terminal", {
      threadId: "th-1",
      machineId: "pc-2",
      placement: "split",
      direction: "down",
    });
    expect(res).toMatchObject({ ok: true, paneId: "p2" });
    expect(requests).toEqual([
      {
        path: "/api/machines/pc-2/fap/handoff-terminal",
        body: {
          thread: "th-1",
          placement: "split",
          direction: "down",
          machineId: "pc-2",
        },
      },
    ]);
  });
});
