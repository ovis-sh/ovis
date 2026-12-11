import { withTempDir } from "../../packages/protocol/fs-test-helpers.ts";
import type { ServerMessage } from "../../packages/protocol/protocol.ts";
import { createServer } from "./index.ts";

/** A test's WebSocket to a server: every frame it was told, in order, and a wait for the next one that matches. */
export class FrameSocket {
  readonly seen: ServerMessage[] = [];
  private readonly waiters = new Set<() => void>();
  readonly opened: Promise<void>;

  constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      this.seen.push(JSON.parse(String(event.data)) as ServerMessage);
      for (const waiter of this.waiters) waiter();
    });
    this.opened = new Promise((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("WebSocket failed")), { once: true });
    });
  }

  /** The first frame from index `from` on that matches, told already or still to come; rejects after 10 s. */
  next(predicate: (message: ServerMessage) => boolean, label: string, from = 0): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = this.seen.slice(from).find(predicate);
        if (!found) return;
        this.waiters.delete(check); clearTimeout(timer); resolve(found);
      };
      const timer = setTimeout(() => { this.waiters.delete(check); reject(new Error(`${label} not received within 10s`)); }, 10_000);
      this.waiters.add(check);
      check();
    });
  }

  send(message: unknown): void { this.ws.send(JSON.stringify(message)); }
}

type TestServer = ReturnType<typeof createServer>;
type TestServerOptions = Omit<NonNullable<Parameters<typeof createServer>[0]>, "port" | "hostname" | "stateDir">;

export function withTestServer<T>(
  options: TestServerOptions & { prefix?: string },
  run: (server: TestServer) => T | Promise<T>,
): Promise<T> {
  const { prefix = "ovis-server-test-", ...serverOptions } = options;
  return withTempDir(prefix, async (stateDir) => {
    const server = createServer({ token: "", ...serverOptions, hostname: "127.0.0.1", port: 0, stateDir });
    try {
      return await run(server);
    } finally {
      await server.stop();
    }
  });
}
