import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { CompletionTracker } from "./panes/completion.ts";
import type { PushService } from "./services/notify/push.ts";
import type { BridgeDescriptor } from "./services/machines/bridge.ts";
import { MachineManager } from "./services/machines/machines.ts";
import type { SshConnection } from "./services/machines/ssh.ts";
import { tcpForward } from "./services/machines/machine-tunnel.fixture.ts";

/** a bridge as `ovis-server remote` starts it on a PC over SSH, in a fresh home, and the descriptor it registers */
async function remoteBridge(root: string, session: string, env: Record<string, string>, use: (descriptor: BridgeDescriptor) => Promise<void>): Promise<void> {
  const herdr = Bun.which("herdr");
  expect(herdr).not.toBeNull();
  const home = join(root, "home");
  const xdg = join(root, "xdg");
  const bridges = join(home, ".config/herdr-web-ui/bridges");
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  const full = { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: xdg, XDG_STATE_HOME: join(root, "state"), HERDR_REMOTE_SESSION: session, HERDR_REMOTE_START_NEW: "1", OVIS_HERDR_BIN: herdr!, ...env };
  const socket = join(xdg, "herdr/sessions", session, "herdr.sock");
  const path = join(bridges, createHash("sha256").update(socket).digest("hex") + ".json");
  const watcher = watch(bridges);
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const registered = new Promise<BridgeDescriptor>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the bridge did not register within 60 s")), 60_000);
      const check = () => {
        if (!existsSync(path)) return;
        clearTimeout(timer);
        resolve(JSON.parse(readFileSync(path, "utf8")) as BridgeDescriptor);
      };
      watcher.on("change", check);
      child = Bun.spawn([process.execPath, join(import.meta.dir, "remote-entry.ts")], { env: full, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
      void child.exited.then((code) => { clearTimeout(timer); reject(new Error(`the bridge exited with ${code} before it registered`)); });
      check();
    });
    await use(await registered);
  } finally {
    watcher.close();
    if (child) { child.kill(); await child.exited; }
    Bun.spawnSync([herdr!, "--session", session, "server", "stop"], { env: full });
  }
}

describe("remote entry shell agents", () => {
  it.skipIf(process.platform === "win32")("offers an agent installed only on the login shell's PATH", async () => {
    const root = mkdtempSync("/tmp/hre-");
    const login = join(root, "login bin");
    mkdirSync(login);
    writeFileSync(join(login, "gjc"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const shell = join(root, "login-shell");
    writeFileSync(shell, `#!/bin/sh\nif [ "$1" = "-l" ] && [ "$2" = "-c" ]; then PATH='${login}:/usr/bin:/bin'; export PATH; exec /bin/sh -c "$3"; fi\nexec /bin/sh "$@"\n`, { mode: 0o755 });
    expect(Bun.which("gjc", { PATH: "/usr/bin:/bin" })).toBeNull();
    try {
      await remoteBridge(root, "t51", { SHELL: shell }, async ({ port, token }) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/agents`, { headers: { authorization: `Bearer ${token}` } });
        expect(response.status).toBe(200);
        const { agents } = await response.json() as { agents: { kind: string; label: string; installed: boolean }[] };
        expect(agents).toContainEqual({ kind: "gjc", label: "Gajae Code", installed: true });
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 90_000);
});

describe("remote entry bridge channel", () => {
  // the app's tunnel, given nothing but the descriptor that bridge wrote, through a stand-in for ssh's forward
  it.skipIf(process.platform === "win32")("answers the protected channel its own registration names, so the app's tunnel opens", async () => {
    const root = mkdtempSync("/tmp/hrp-");
    const manager = new MachineManager(join(root, "manager"), {} as PushService, {} as CompletionTracker);
    const forwards: { stop(): void }[] = [];
    const closers: (() => void)[] = [];
    const ssh = { whenClosed: (stop: () => void) => closers.push(stop), forward: async (local: number, remote: number) => {
      const forward = tcpForward(local, remote);
      forwards.push(forward);
      return { listening: () => true, close: async () => { forward.stop(); } };
    } } as unknown as SshConnection;
    const tunnel = (manager as unknown as { tunnel(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<{ url: string; token: string }> }).tunnel.bind(manager);
    try {
      await remoteBridge(root, "t52", {}, async (descriptor) => {
        const endpoint = await tunnel(ssh, descriptor);
        expect(endpoint.token).toBe(descriptor.token);
        expect((await fetch(`${endpoint.url}/api/agents`, { headers: { authorization: `Bearer ${endpoint.token}` } })).status).toBe(200);
      });
    } finally {
      for (const stop of closers) stop();
      for (const forward of forwards) forward.stop();
      await manager.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});
