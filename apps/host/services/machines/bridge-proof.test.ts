import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { readProcessBirth } from "../../platform/process-owner.ts";
import type { PushService } from "../notify/push.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { registeredBridge, stopRegisteredBridge } from "./bridge-proof.ts";
import { fixtureChannel } from "./machine-tunnel.fixture.ts";
import { BRIDGE_TOO_OLD, MachineActionRequired } from "./machine-setup.ts";
import { MachineManager } from "./machines.ts";
import type { SshConnection } from "./ssh.ts";

const TOKEN = "c".repeat(64);

const stops: (() => unknown)[] = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });

describe("a bridge registered before its protected channel", () => {
  async function opened(fields: Partial<BridgeDescriptor>): Promise<{ refusal: unknown; forwards: number }> {
    const manager = new MachineManager(mkdtempSync(join(tmpdir(), "ovis-bridge-unproven-")), {} as PushService, {} as CompletionTracker);
    stops.push(() => manager.stop());
    let forwards = 0;
    const ssh = { forward: async () => { forwards++; return { listening: () => true, close: async () => {} }; } } as unknown as SshConnection;
    const descriptor: BridgeDescriptor = { port: 18472, token: TOKEN, pid: 4242, socket_path: "/s", bridge_protocol: 1, bundle_version: REMOTE_BUNDLE_VERSION, ...fields };
    const tunnel = (manager as unknown as { tunnel(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<unknown> }).tunnel.bind(manager);
    const refusal = await tunnel(ssh, descriptor).then(() => null, (error: unknown) => error);
    return { refusal, forwards };
  }

  it("is never forwarded to, so never sent its token: one this app started goes through its update, a PC's own Ovis is updated there", async () => {
    const older = String(Number(REMOTE_BUNDLE_VERSION) - 1);
    const managed = await opened({ managed_remote: true, bundle_version: older });
    const own = await opened({ managed_remote: false, bundle_version: older });
    const current = await opened({ managed_remote: true });
    expect([managed.refusal instanceof MachineActionRequired && managed.refusal.action, own.refusal instanceof MachineActionRequired && own.refusal.action])
      .toEqual(["update_bridge", "setup"]);
    // its update would install this same bundle again: no update is asked for, so none repeats
    expect([current.refusal instanceof MachineActionRequired, (current.refusal as Error).message]).toEqual([false, BRIDGE_TOO_OLD]);
    expect([managed.forwards, own.forwards, current.forwards]).toEqual([0, 0, 0]);
    expect((await opened({ managed_remote: true, bundle_version: older, ...fixtureChannel(18472) })).forwards).toBe(1);
  });
});

describe.skipIf(process.platform !== "linux")("telling a bridge too old to prove itself from another process at its pid", () => {
  it("is the process that registered it alone, read on the PC with no token", async () => {
    const home = mkdtempSync(join(tmpdir(), "ovis-bridge-registered-"));
    const child = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    stops.push(() => { child.kill(); rmSync(home, { recursive: true, force: true }); });
    const reading = readProcessBirth(child.pid);
    if (reading.state !== "identified") throw new Error(`no birth read for ${child.pid}`);
    const descriptor: BridgeDescriptor = { managed_remote: true, port: 18472, token: TOKEN, pid: child.pid, birth: reading.birth, socket_path: "/home/fixture/.config/herdr/herdr.sock", bridge_protocol: 1, bundle_version: "59" };
    const registry = join(home, ".config", "herdr-web-ui", "bridges");
    mkdirSync(registry, { recursive: true });
    writeFileSync(join(registry, createHash("sha256").update(descriptor.socket_path).digest("hex") + ".json"), JSON.stringify(descriptor));
    const commands: string[] = [];
    const ssh = { run: async (script: string) => { commands.push(script); return Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home }).nothrow().text(); } } as unknown as SshConnection;
    expect(await registeredBridge(ssh, "posix", descriptor)).toBe(true);
    // another birth at that pid: a process that took it after the bridge ended
    const [boot, ticks] = reading.birth.value.split(":");
    expect(await registeredBridge(ssh, "posix", { ...descriptor, birth: { ...reading.birth, value: `${boot}:${Number(ticks) + 1}` } })).toBe(false);
    // a pid its registration does not name
    expect(await registeredBridge(ssh, "posix", { ...descriptor, pid: process.pid })).toBe(false);
    // no recorded birth: nothing tells it from a process that took its pid, so nothing is even asked
    const asked = commands.length;
    const { birth: _, ...birthless } = descriptor;
    expect(await registeredBridge(ssh, "posix", birthless)).toBe(false);
    expect(commands.length).toBe(asked);
    expect(commands.join("\n")).not.toContain(TOKEN);
  });

  it("stops the bridge through a handle bound to the process it checked, and leaves another process at that pid running", async () => {
    const spawn = () => Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const bridge = spawn(), other = spawn();
    stops.push(() => { bridge.kill(); other.kill(); });
    const birthOf = (pid: number) => {
      const reading = readProcessBirth(pid);
      if (reading.state !== "identified") throw new Error(`no birth read for ${pid}`);
      return reading.birth;
    };
    const commands: string[] = [];
    // the PC's newly installed server, as this checkout's remote entry
    const entry = join(import.meta.dir, "../../remote-entry.ts");
    const ssh = { run: async (script: string) => {
      commands.push(script);
      return Bun.$`sh -c ${script.replace(/^"\$HOME\/[^"]+\/ovis-server" remote /, `"${process.execPath}" "${entry}" `)}`.nothrow().text();
    } } as unknown as SshConnection;
    const registration: BridgeDescriptor = { managed_remote: true, port: 18472, token: TOKEN, pid: bridge.pid, birth: birthOf(bridge.pid), socket_path: "/s", bridge_protocol: 1, bundle_version: "59" };
    // the bridge's registration, its pid now another process's, which started later: what a pid taken after the bridge
    // ended looks like (two processes started in the same clock tick share a birth, so the later one is written out)
    const [boot, ticks] = birthOf(other.pid).value.split(":");
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, pid: other.pid, birth: { platform: "linux", value: `${boot}:${Number(ticks) - 1}` } }, "linux-x64")).toBe(false);
    expect([other.exitCode, other.signalCode, other.killed]).toEqual([null, null, false]);
    expect(() => process.kill(other.pid, 0)).not.toThrow();
    // no recorded birth: never stopped, and nothing is run on the PC
    const asked = commands.length;
    const { birth: _, ...birthless } = registration;
    expect(await stopRegisteredBridge(ssh, "posix", birthless, "linux-x64")).toBe(false);
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, birth: { platform: "win32", value: "1" } }, "linux-x64")).toBe(false);
    // a Mac has no handle bound to a process to stop it through: nothing is run there
    expect(await stopRegisteredBridge(ssh, "posix", registration, "darwin-arm64")).toBe(false);
    expect(commands.length).toBe(asked);
    expect(bridge.exitCode).toBeNull();
    expect(await stopRegisteredBridge(ssh, "posix", registration, "linux-x64")).toBe(true);
    await bridge.exited;
    expect([bridge.signalCode, other.exitCode]).toEqual(["SIGTERM", null]);
    // never a signal by the pid's number alone
    expect(commands.every((command) => command.includes(" remote --stop-pinned "))).toBe(true);
    expect(commands.join("\n")).not.toMatch(/\bkill\b/);
    expect(commands.join("\n")).not.toContain(TOKEN);
  });
});
