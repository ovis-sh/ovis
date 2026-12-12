import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BridgeDescriptor } from "./bridge.ts";
import { provenTunnel } from "./bridge-proof.ts";
import { openWebForward } from "./port-forward.ts";
import { SshConnection } from "./ssh.ts";

// A stand-in for OpenSSH with connection sharing (Linux, macOS): a master that makes its control socket, and `-O forward` /
// `-O cancel` of a `-L` whose local end is a TCP address or a Unix socket path, relayed to the remote TCP address.
const FAKE_SSH = String.raw`#!/bin/sh
ctl=""; op=""; spec=""; master=""; prev=""
for a in "$@"; do
  [ "$prev" = "-S" ] && ctl="$a"
  [ "$prev" = "-O" ] && op="$a"
  [ "$prev" = "-L" ] && spec="$a"
  [ "$a" = "-M" ] && master=1
  prev="$a"
done
if [ -n "$master" ]; then : > "$ctl"; exec sleep 600; fi
key=$(printf '%s' "$spec" | cksum | cut -d' ' -f1)
if [ "$op" = cancel ]; then kill "$(cat "$FAKE_DIR/fwd-$key")" 2>/dev/null; exit 0; fi
if [ "$op" = forward ]; then
  ready="$FAKE_DIR/ready-$key"; rm -f "$ready"; mkfifo "$ready"
  "$FAKE_BUN" "$FAKE_DIR/relay.ts" "$spec" "$ready" </dev/null >/dev/null 2>&1 &
  echo $! > "$FAKE_DIR/fwd-$key"; echo $! >> "$FAKE_DIR/pids"
  read -r said < "$ready"
  [ "$said" = ok ] && exit 0
  echo "mux_client_forward: forwarding request failed: Port forwarding failed" >&2; exit 255
fi
exit 0
`;

const RELAY = String.raw`
import { writeFileSync } from "node:fs";
const [spec, ready] = process.argv.slice(2);
const parts = spec.split(":");
const [rhost, rport] = parts.slice(-2);
const local = parts.slice(0, -2).join(":");
const target = { hostname: rhost === "localhost" ? "127.0.0.1" : rhost, port: Number(rport) };
const socket = {
  open(client) {
    client.data = { queue: [] };
    Bun.connect({ ...target, socket: {
      open(peer) { client.data.peer = peer; for (const chunk of client.data.queue) peer.write(chunk); },
      data(_peer, chunk) { client.write(chunk); },
      close() { client.end(); },
      error() { client.end(); },
    } }).catch(() => client.end());
  },
  data(client, chunk) { if (client.data.peer) client.data.peer.write(chunk); else client.data.queue.push(Buffer.from(chunk)); },
  close(client) { client.data.peer?.end(); },
};
try {
  if (local.startsWith("/")) Bun.listen({ unix: local, socket });
  else { const at = local.lastIndexOf(":"); Bun.listen({ hostname: local.slice(0, at), port: Number(local.slice(at + 1)), socket }); }
  writeFileSync(ready, "ok\n");
} catch {
  writeFileSync(ready, "fail\n");
  process.exit(1);
}
`;

describe.skipIf(process.platform === "win32")("an SSH forward over a shared connection", () => {
  const cleanups: (() => void | Promise<void>)[] = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  async function connected() {
    const root = mkdtempSync(join(tmpdir(), "herdr-ssh-forward-"));
    writeFileSync(join(root, "ssh"), FAKE_SSH);
    chmodSync(join(root, "ssh"), 0o755);
    writeFileSync(join(root, "relay.ts"), RELAY);
    const saved = { OVIS_SSH: process.env["OVIS_SSH"], FAKE_DIR: process.env["FAKE_DIR"], FAKE_BUN: process.env["FAKE_BUN"] };
    Object.assign(process.env, { OVIS_SSH: join(root, "ssh"), FAKE_DIR: root, FAKE_BUN: process.execPath });
    const ssh = new SshConnection({ destination: "pc" }, join(root, "state"), undefined, false, true);
    cleanups.push(() => {
      ssh.close();
      let pids = "";
      try { pids = readFileSync(join(root, "pids"), "utf8"); } catch {}
      for (const pid of pids.split("\n").filter(Boolean)) try { process.kill(Number(pid)); } catch {}
      for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      rmSync(root, { recursive: true, force: true });
    });
    await ssh.start();
    return ssh;
  }

  function service(answer: string) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(answer) });
    cleanups.push(() => server.stop(true));
    return server;
  }

  /**
   * Another program on this PC that takes every TCP port the moment this process lets go of it. A forward whose port is
   * found free, let go, and bound again later loses it in between; one that holds the port it listens on from the start
   * does not.
   */
  function squatOnReleasedPorts() {
    const close = Server.prototype.close;
    const squatters: { stop(closeActive?: boolean): void }[] = [];
    Server.prototype.close = function (this: Server, done?: (error?: Error) => void) {
      const address = this.address();
      return close.call(this, (error?: Error) => {
        if (address && typeof address === "object") {
          try { squatters.push(Bun.listen({ hostname: address.address, port: address.port, socket: { data() {} } })); } catch {}
        }
        done?.(error);
      });
    } as typeof Server.prototype.close;
    cleanups.push(() => {
      Server.prototype.close = close;
      for (const squatter of squatters) squatter.stop(true);
    });
  }

  it("opens a browser's forward on a port nothing else can take before it listens", async () => {
    const ssh = await connected();
    const devServer = service("dev server");
    squatOnReleasedPorts();
    const runtime = { machine: { kind: "ssh" as const, state: "connected" as const }, ssh };
    const port = await openWebForward(runtime, "pc", devServer.port, "127.0.0.1", 1, new AbortController().signal);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("dev server");
  });

  it("reaches a bridge without the channel on a port nothing else can take before it listens", async () => {
    const ssh = await connected();
    const bridge = service("bridge");
    squatOnReleasedPorts();
    const descriptor = { port: bridge.port, token: "a".repeat(64), pid: process.pid, socket_path: "/s", bridge_protocol: 0, bundle_version: "" } as BridgeDescriptor;
    const endpoint = await provenTunnel(ssh, descriptor, { channelPinned: false, channelBundle: false });
    expect(endpoint.transport).toBe("plain");
    expect(await (await fetch(`${endpoint.url}/`)).text()).toBe("bridge");
  });
});
