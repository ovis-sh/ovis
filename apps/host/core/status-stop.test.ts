import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.ts";
import { bounded, deferred } from "../relay/test-helpers.ts";

const result = { snapshot: { panes: [], agents: [], workspaces: [], tabs: [], layouts: [], protocol: 1, version: "fixture" } };

/** A herdr socket that answers each request through `handle`, which may hold the reply. */
function fixture(path: string, handle: (method: string, reply: () => void) => void) {
  return Bun.listen<{ buffer: string }>({
    unix: path,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        const end = socket.data.buffer.indexOf("\n");
        if (end < 0) return;
        const request = JSON.parse(socket.data.buffer.slice(0, end)) as { id: string; method: string };
        socket.data.buffer = socket.data.buffer.slice(end + 1);
        handle(request.method, () => {
          if (request.method === "events.subscribe") return;
          socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
        });
      },
    },
  });
}

// A snapshot read still waiting on herdr when the host stops must not read again: the retry would go to whatever
// socket is configured by then (the next host's, or the next test's), not to the herdr the stopped host served.
for (const replaced of [false, true]) it(`a snapshot read under way when the host stops sends no snapshot afterwards (socket replaced: ${replaced})`, async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-status-stop-"));
  const original = process.env["HERDR_SOCKET"];
  const oldPath = join(root, "old.sock");
  const newPath = join(root, "new.sock");
  const held = deferred<() => void>();
  let hold = false;
  const first = fixture(oldPath, (method, reply) => {
    if (hold && method === "session.snapshot") {
      hold = false;
      held.resolve(reply);
    } else reply();
  });
  const requests: string[] = [];
  const second = fixture(newPath, (method, reply) => { requests.push(method); reply(); });
  let app: ReturnType<typeof createServer> | undefined;
  try {
    process.env["HERDR_SOCKET"] = oldPath;
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", machines: false, sidecar: false, registerBridge: false, tailscaleOwner: null, stateDir: join(root, "state") });
    const core = app.context.services.core;
    await bounded(core.clientSnapshot(), 1_000, "the first client snapshot");
    hold = true;
    const read = core.clientSnapshot().then(() => "returned", () => "rejected");
    const release = await bounded(held.promise, 1_000, "the old socket holding the client snapshot");
    await app.stop();
    app = undefined;
    if (replaced) process.env["HERDR_SOCKET"] = newPath;
    release();
    await bounded(read, 1_000, "the stopped host's snapshot read settling");
    expect(requests).not.toContain("session.snapshot");
  } finally {
    await app?.stop();
    first.stop(true);
    second.stop(true);
    if (original === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = original;
    rmSync(root, { recursive: true, force: true });
  }
});
