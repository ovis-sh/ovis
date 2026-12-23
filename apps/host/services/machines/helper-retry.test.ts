/**
 * An SSH PC's bridge update whose helper cannot be downloaded, on a real manager over a temp dir: only ssh and the
 * release page are stand-ins. The PC answers over SSH and runs the bridge of the version before.
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import { fixtureChannel, registryLine } from "./machine-tunnel.fixture.ts";
import { MachineManager } from "./machines.ts";
import type { Runtime } from "./machines-parts.ts";
import { SshConnection } from "./ssh.ts";

const ID = "00000000-0000-4000-8000-0000000000bb";
const SOCKET = "/home/u/.config/herdr/herdr.sock";
const LATER = "The Ovis helper for this PC could not be downloaded yet. Ovis tries again by itself.";
const NOT_NOW = "The Ovis helper for this PC could not be downloaded. Try again in a few minutes.";

let shown: () => unknown = () => null;
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

type Inside = { machines: Map<string, Runtime>; reconnect(runtime: Runtime): Promise<void>; autoChain: Promise<void> };

function fixture({ auto = true, download = () => new Response("Not Found", { status: 404 }) }: { auto?: boolean; download?: () => Response } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-helper-"));
  writeFileSync(join(dir, "machines.json"), JSON.stringify([{ id: ID, name: "lab", enabled: false, target: { destination: "lab.invalid" }, snapshot: null }]));
  writeFileSync(join(dir, "machine-settings.json"), JSON.stringify({ auto_update_bridges: auto }));
  const before = process.env["OVIS_BUNDLE_MANIFEST"];
  process.env["OVIS_BUNDLE_MANIFEST"] = "https://releases.invalid/manifest.json";
  const asked: string[] = [];
  const world = { download, sshUp: true, bridge: true, password: false, starts: 0, hold: null as Promise<void> | null };
  const spies = [
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (url: unknown) => { asked.push(String(url)); return world.download(); }, { preconnect: fetch.preconnect })),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(SshConnection.prototype, "start").mockImplementation(async function (this: SshConnection, challenge) {
      world.starts += 1;
      await world.hold;
      if (!world.sshUp) throw new Error("ssh: connect to host lab.invalid port 22: Connection timed out");
      if (!world.password) return;
      if (!challenge) throw new Error("u@lab.invalid: Permission denied (publickey,password).");
      this.usedSecret = true;
    }),
    spyOn(SshConnection.prototype, "close").mockImplementation(() => {}),
    spyOn(SshConnection.prototype, "connected").mockImplementation(() => true),
    spyOn(SshConnection.prototype, "run").mockImplementation(async (script: string) => {
      const descriptor = { pid: 4242, port: 29430, token: "a".repeat(64), socket_path: SOCKET, bridge_protocol: 1, bundle_version: "18", managed_remote: true, birth: { platform: "linux", value: "00000000-0000-4000-8000-000000000000:4242" }, ...fixtureChannel(29430) };
      if (script.startsWith("ovis_uid=")) return world.bridge ? registryLine(descriptor) : "";
      if (script.includes("uname")) return `Linux\nx86_64\n/home/u\n/home/u/.config\n/usr/bin/herdr\n${world.bridge ? `bundle-older\n${registryLine(descriptor)}\n` : ""}`;
      if (script.includes("socket=")) return SOCKET;
      if (script.includes("--version")) return "herdr 0.9.3";
      if (script.includes("kill -0")) return "live";
      if (script.includes(".config/herdr-web-ui/bridges/")) return "";
      throw new Error(`Unexpected remote mutation: ${script}`);
    }),
  ];
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, () => new Promise(() => {}));
  const inside = manager as unknown as Inside;
  const runtime = inside.machines.get(ID)!;
  runtime.machine.enabled = true;
  cleanups.push(async () => {
    await manager.stop();
    for (const spy of spies) spy.mockRestore();
    if (before === undefined) delete process.env["OVIS_BUNDLE_MANIFEST"]; else process.env["OVIS_BUNDLE_MANIFEST"] = before;
    rmSync(dir, { recursive: true, force: true });
  });
  const view = () => structuredClone(manager.list().find((machine) => machine.id === ID)!);
  shown = () => ({ asked, state: view().state, action: view().action_required, error: view().error, updating: view().updating });
  return { manager, inside, runtime, asked, view, world };
}

async function until(done: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 8000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}; ${JSON.stringify(shown())}`);
    await Bun.sleep(10);
  }
}
const waiting = (runtime: Runtime) => () => runtime.retry !== undefined && !runtime.machine.updating;

describe("a helper that cannot be downloaded", () => {
  it("is tried again by itself after the app's update, and the PC says so in plain words", async () => {
    const { inside, runtime, asked, view } = fixture();
    void inside.reconnect(runtime);
    await until(() => asked.length >= 1 && !runtime.machine.updating && runtime.machine.state !== "reconnecting" || waiting(runtime)() && asked.length >= 1, "the first download");
    expect(view()).toMatchObject({ state: "reconnecting", error: LATER, update_error: NOT_NOW, action_required: null });
    expect(view().retry_in_ms).toBeGreaterThanOrEqual(0);
    // it answered over SSH: it is not a PC that does not respond
    expect(view().failing_ms).toBeUndefined();
    await until(() => asked.length >= 3, "two more downloads with no press");
  });

  const broken: [string, () => Response][] = [
    ["a server error", () => new Response("", { status: 503 })],
    ["no connection", () => { throw new TypeError("Unable to connect. Is the computer able to access the url?"); }],
    ["an answer that breaks off", () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("{\"version\":")); controller.error(new Error("socket closed")); } }))],
  ];
  for (const [name, download] of broken) it(`is tried again after ${name}`, async () => {
    const { inside, runtime, asked, view } = fixture({ download });
    void inside.reconnect(runtime);
    await until(() => asked.length >= 1 && !runtime.machine.updating, "the first download");
    expect(view()).toMatchObject({ state: "reconnecting", error: LATER });
  });

  it("goes on with an update the person pressed for, with automatic updates off, and through a time the PC is away", async () => {
    const { manager, inside, runtime, asked, view, world } = fixture({ auto: false });
    void inside.reconnect(runtime);
    await until(() => runtime.machine.state === "error", "the PC that waits for a press");
    expect(view()).toMatchObject({ action_required: "update_bridge" });
    expect(asked).toEqual([]);
    manager.updateBridge(ID);
    await until(() => asked.length === 1 && waiting(runtime)(), "the pressed update");
    expect(view()).toMatchObject({ state: "reconnecting", error: LATER });
    world.sshUp = false;
    await until(() => view().error?.includes("Connection timed out") === true, "the PC away");
    world.sshUp = true;
    await until(() => asked.length >= 2, "the next download with no press");
  });

  it("goes on by itself no longer once the person turned automatic updates off", async () => {
    const { manager, inside, runtime, asked, view } = fixture();
    void inside.reconnect(runtime);
    await until(() => asked.length === 1 && waiting(runtime)(), "the automatic update");
    manager.updateSettings({ auto_update_bridges: false });
    await until(() => runtime.machine.state === "error", "the PC that waits for a press");
    expect(view()).toMatchObject({ action_required: "update_bridge" });
    expect(asked).toHaveLength(1);
  });

  it("leaves the PC with its Update button and tries no more, once automatic updates are turned off: also one that is away", async () => {
    for (const when of ["in the wait", "in a try to connect", "in the wait of a PC that is away"] as const) {
      const { manager, inside, runtime, asked, view, world } = fixture();
      void inside.reconnect(runtime);
      await until(() => asked.length === 1 && waiting(runtime)(), "the automatic update");
      world.sshUp = false;
      const connects = Promise.withResolvers<void>();
      let trying: Promise<void> | undefined;
      if (when === "in a try to connect") { world.hold = connects.promise; trying = inside.reconnect(runtime); }
      if (when === "in the wait of a PC that is away") await until(() => view().error?.includes("Connection timed out") === true, "the PC away");
      manager.updateSettings({ auto_update_bridges: false });
      const starts = world.starts;
      connects.resolve();
      await trying;
      await inside.autoChain;
      expect({ when, ...view() }).toMatchObject({ when, state: "error", action_required: "update_bridge", error: NOT_NOW });
      expect(runtime.retry).toBeUndefined();
      expect(world.starts).toBe(starts);
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    }
  });

  it("asks when the setting was turned off while the automatic update ran", async () => {
    const { manager, inside, runtime, asked, view, world } = fixture();
    world.download = () => { manager.updateSettings({ auto_update_bridges: false }); return new Response("", { status: 404 }); };
    void inside.reconnect(runtime);
    await until(() => asked.length === 1 && !runtime.machine.updating, "the automatic update");
    expect(view()).toMatchObject({ state: "error", error: NOT_NOW, action_required: "update_bridge" });
    expect(runtime.retry).toBeUndefined();
  });

  it("stops at a cancel between two tries", async () => {
    const { manager, inside, runtime, asked } = fixture();
    void inside.reconnect(runtime);
    await until(() => asked.length === 1 && waiting(runtime)(), "the automatic update");
    expect(manager.cancelUpdate(ID)).toBe(true);
    await until(() => runtime.machine.state === "error", "the PC that waits for a press");
    expect(asked).toHaveLength(1);
  });

  it("stops at a person's Cancel or Disconnect, with automatic updates off", async () => {
    for (const end of ["cancel", "disconnect"] as const) {
      const { manager, inside, runtime, asked, view } = fixture({ auto: false });
      manager.updateBridge(ID);
      await until(() => asked.length === 1 && waiting(runtime)(), "the pressed update");
      if (end === "cancel") {
        const again = manager.updateBridge(ID);
        manager.action(again.id, { action: "cancel" });
      } else {
        manager.patch(ID, { enabled: false });
        manager.patch(ID, { enabled: true });
      }
      const before = asked.length;
      await until(() => runtime.machine.state === "error", `${end}: the PC that waits for a press`);
      await inside.autoChain;
      expect(view()).toMatchObject({ action_required: "update_bridge" });
      expect(asked.length).toBe(before);
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    }
  });

  it("takes back its promise at once where the tries end: at a Disconnect, a cancel, or automatic updates turned off", async () => {
    const ends: Record<string, (manager: MachineManager) => void> = {
      disconnect: (manager) => manager.patch(ID, { enabled: false }),
      cancel: (manager) => { expect(manager.cancelUpdate(ID)).toBe(true); },
      setting: (manager) => { manager.updateSettings({ auto_update_bridges: false }); },
    };
    const left: Record<string, unknown> = {};
    for (const [name, end] of Object.entries(ends)) {
      const { manager, inside, runtime, asked, view } = fixture();
      void inside.reconnect(runtime);
      await until(() => asked.length === 1 && waiting(runtime)(), "the automatic update");
      expect(view()).toMatchObject({ error: LATER });
      const told: (string | null)[] = [];
      const stop = manager.subscribe(() => { told.push(view().error); });
      end(manager);
      stop();
      expect(JSON.stringify(view())).not.toContain("tries again");
      left[name] = { error: view().error, told: told.at(-1) };
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    }
    expect(left).toEqual({ disconnect: { error: null, told: null }, cancel: { error: null, told: null }, setting: { error: NOT_NOW, told: NOT_NOW } });
  });

  it("keeps its promise for an update the person pressed for when automatic updates are turned off, and other words at a cancel", async () => {
    const { manager, inside, runtime, asked, view, world } = fixture();
    void inside.reconnect(runtime);
    await until(() => asked.length === 1 && waiting(runtime)(), "the automatic update");
    manager.updateBridge(ID);
    await until(() => asked.length === 2 && waiting(runtime)(), "the pressed update");
    manager.updateSettings({ auto_update_bridges: false });
    expect(view()).toMatchObject({ state: "reconnecting", error: LATER });
    world.sshUp = false;
    await until(() => view().error?.includes("Connection timed out") === true, "the PC away");
    expect(manager.cancelUpdate(ID)).toBe(true);
    expect(view().error).toContain("Connection timed out");
  });

  it("promises nothing where no try follows: a PC being added, and one herdr saved whose bridge was not approved", async () => {
    const { manager, inside, runtime, asked, view, world } = fixture();
    world.bridge = false;
    const added = manager.setup({ destination: "new.invalid" });
    await until(() => manager.job(added.id)!.phase === "approval", "the review");
    manager.action(added.id, { action: "approve" });
    await until(() => manager.job(added.id)!.phase === "failed", "the failed setup");
    expect(manager.job(added.id)).toMatchObject({ error: NOT_NOW });
    expect(manager.list().map((machine) => machine.id)).toEqual(["local", ID]);

    world.bridge = true;
    spyOnce(inside, "mayManageBridge", () => false);
    const reviewed = manager.setup({ destination: "lab.invalid", machine_id: ID, update_remote: true });
    await until(() => manager.job(reviewed.id)!.phase === "approval", "the review");
    manager.action(reviewed.id, { action: "approve" });
    await until(() => manager.job(reviewed.id)!.phase === "failed", "the failed update");
    expect(view()).toMatchObject({ state: "error", error: NOT_NOW, action_required: "update_bridge" });
    expect(runtime.retry).toBeUndefined();
    expect(asked).toHaveLength(2);
  });

  it("asks again where a password signed in: the saved key of a try by itself would not get in", async () => {
    const { manager, runtime, asked, view, world } = fixture();
    world.password = true;
    const signedIn = manager.setup({ destination: "lab.invalid", machine_id: ID, update_remote: true });
    await until(() => manager.job(signedIn.id)!.phase === "approval", "the review");
    manager.action(signedIn.id, { action: "approve" });
    await until(() => manager.job(signedIn.id)!.phase === "failed", "the failed update");
    expect(asked).toHaveLength(1);
    expect(view()).toMatchObject({ state: "error", error: NOT_NOW, action_required: "update_bridge" });
    expect(runtime.retry).toBeUndefined();
  });

  it("keeps a download that is not the right helper as an error to look at", async () => {
    const { inside, runtime, view } = fixture({ download: () => Response.json({ version: "1", assets: {} }) });
    void inside.reconnect(runtime);
    await until(() => runtime.machine.error === "Remote bundle version mismatch", "the refused download");
    expect(view()).toMatchObject({ state: "error", action_required: "update_bridge" });
  });
});

function spyOnce(inside: Inside, name: string, answer: () => boolean): void {
  const spy = spyOn(inside as unknown as Record<string, () => boolean>, name).mockImplementation(answer);
  cleanups.push(() => spy.mockRestore());
}
