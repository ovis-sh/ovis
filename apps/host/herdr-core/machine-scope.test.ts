import { afterEach, describe, expect, it } from "bun:test";
import { encodeFrame, FRAME_DATA, type HcTransport, makeFrameReader } from "../../../packages/hc/connection.ts";
import { MachineScopedConnection } from "./machine-scope.ts";

type Handler = (params: Record<string, unknown>) => unknown;

class StubTransport implements HcTransport {
  readonly readable: ReadableStream<Uint8Array>;
  readonly exited: Promise<unknown>;
  readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private endExited!: () => void;
  private plain = true;
  private readonly frames = makeFrameReader((frame) => this.onFrame(frame.channel, frame.payload), () => {});

  constructor(private readonly handlers: Record<string, Handler>) {
    this.readable = new ReadableStream({ start: (controller) => { this.controller = controller; } });
    const { promise, resolve } = Promise.withResolvers<unknown>();
    this.exited = promise;
    this.endExited = () => resolve(null);
  }

  write(bytes: Uint8Array): void {
    if (this.plain) {
      this.plain = false;
      this.controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
        id: 0,
        jsonrpc: "2.0",
        result: {
          generation: 1,
          framed: true,
          version: "0.1.23",
          core: { id: "hub-core", name: "hub" },
          methods: Object.keys(this.handlers),
          features: ["framed", "attach", "events"],
        },
      })}\n`));
      return;
    }
    this.frames(bytes);
  }

  kill(): void {
    try { this.controller.close(); } catch { /* already closed */ }
    this.endExited();
  }

  private onFrame(channel: number, payload: Uint8Array): void {
    if (channel !== 0) return;
    const message = JSON.parse(new TextDecoder().decode(payload)) as { id?: number; method: string; params: Record<string, unknown> };
    this.calls.push({ method: message.method, params: message.params });
    const handler = this.handlers[message.method];
    const reply = handler
      ? { id: message.id, jsonrpc: "2.0", result: handler(message.params) }
      : { id: message.id, jsonrpc: "2.0", error: { code: -32601, message: `unknown method ${message.method}`, data: { kind: "unknown_method" } } };
    this.controller.enqueue(encodeFrame(0, FRAME_DATA, JSON.stringify(reply)));
  }
}

const connections: MachineScopedConnection[] = [];
afterEach(() => {
  for (const hc of connections.splice(0)) hc.close();
});

function setup(extra: Record<string, Handler> = {}) {
  const transports: StubTransport[] = [];
  const handlers: Record<string, Handler> = {
    "machine.list": () => ({
      machines: [{ name: "lab", id: "remote-id-42", host: "lab.local", state: "connected", target: "lab", version: "0.1.23" }],
    }),
    "file.read": () => ({ first: 1, last: 2, lines: 2, text: "alpha\nbeta\n" }),
    "file.write": () => ({ bytes: 11, path: "/repo/out.txt" }),
    "file.edit": () => ({ bytes: 12, path: "/repo/out.txt" }),
    "doc.get": () => ({ value: null, version: 0 }),
    "doc.set": () => ({ version: 1 }),
    "machine.exec": () => ({ code: 0, ms: 1, signal: null, stderr: "", stdout: "ok\n", timed_out: false, truncated: false }),
    "terminal.list": () => ({ terminals: [], hidden_finished: 0, machines: [] }),
    "terminal.run": (params) => ({
      address: "lab/t7",
      argv: ["sh"],
      cols: 80,
      created_ms: 1,
      cwd: typeof params["cwd"] === "string" ? params["cwd"] : "/",
      labels: {},
      rows: 24,
      screen: "exact",
      state: "live",
    }),
    "terminal.get": () => ({
      address: "lab/t7",
      argv: ["sh"],
      cols: 80,
      created_ms: 1,
      cwd: "/",
      labels: {},
      rows: 24,
      screen: "exact",
      state: "live",
    }),
    ...extra,
  };
  const hc = new MachineScopedConnection(() => {
    const transport = new StubTransport(handlers);
    transports.push(transport);
    return transport;
  }, "lab", "remote-id-42");
  connections.push(hc);
  return { hc, calls: () => transports.flatMap((transport) => transport.calls) };
}

describe("MachineScopedConnection", () => {
  it("injects on=<remote core id> for file.read, file.write, and file.edit", async () => {
    const { hc, calls } = setup();

    const read = await hc.call("file.read", { path: "/repo/README.md", offset: 1, limit: 20 });
    expect(read).toEqual({ first: 1, last: 2, lines: 2, text: "alpha\nbeta\n" });

    const written = await hc.call("file.write", { path: "/repo/out.txt", data: "hello world", on: "other-machine" });
    expect(written).toEqual({ bytes: 11, path: "/repo/out.txt" });

    const edited = await hc.call("file.edit", { path: "/repo/out.txt", edits: [{ old: "hello", new: "hi" }] });
    expect(edited).toEqual({ bytes: 12, path: "/repo/out.txt" });

    const fileCalls = calls().filter((entry) => entry.method.startsWith("file."));
    expect(fileCalls).toEqual([
      { method: "file.read", params: { path: "/repo/README.md", offset: 1, limit: 20, on: "remote-id-42" } },
      { method: "file.write", params: { path: "/repo/out.txt", data: "hello world", on: "remote-id-42" } },
      { method: "file.edit", params: { path: "/repo/out.txt", edits: [{ old: "hello", new: "hi" }], on: "remote-id-42" } },
    ]);
  });

  it("preserves scoping for terminal.run, doc.*, machine.exec, terminal.get, and terminal.list", async () => {
    const { hc, calls } = setup();

    const spawned = await hc.call("terminal.run", { cwd: "/repo" });
    expect(spawned.address).toBe("t7");

    await hc.call("doc.get", { name: "ovis-layout" });
    await hc.call("doc.set", { name: "ovis-layout", value: {}, version: 0 });
    await hc.call("machine.exec", { argv: ["true"] });
    const fetched = await hc.call("terminal.get", { terminal: "t7" });
    expect(fetched.address).toBe("t7");
    await hc.call("terminal.list", {});

    const recorded = calls().filter((entry) => entry.method !== "machine.list");
    expect(recorded).toEqual([
      { method: "terminal.run", params: { cwd: "/repo", on: "remote-id-42" } },
      { method: "doc.get", params: { name: "ovis-layout", on: "remote-id-42" } },
      { method: "doc.set", params: { name: "ovis-layout", value: {}, version: 0, on: "remote-id-42" } },
      { method: "machine.exec", params: { argv: ["true"], on: "remote-id-42" } },
      { method: "terminal.get", params: { terminal: "remote-id-42/t7" } },
      { method: "terminal.list", params: {} },
    ]);
  });
});
