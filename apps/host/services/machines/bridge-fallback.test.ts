import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, type Machine, REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { channelReady } from "./bridge-proof.ts";
import { BRIDGE_CHANNEL_GONE } from "./machine-setup.ts";
import { channelInFront, fixtureChannel, tcpForward } from "./machine-tunnel.fixture.ts";
import { MachineManager } from "./machines.ts";
import { posixHost } from "./remote-host.ts";
import { SshConnection } from "./ssh.ts";

const SOCKET = "/home/fixture/.config/herdr/herdr.sock";
const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/**
 * PCs over SSH as this app reaches them, each by its destination: the bridge it registers, and its HTTP side, which says
 * what was sent to it and lets in that bridge's token alone. A forward to a bridge whose registration names a channel gets
 * the channel in front of that side; one to a bridge without, that side itself, as before the channel.
 */
function pcs() {
  const bridges = new Map<string, BridgeDescriptor>();
  const heard = new Map<string, string[]>();
  const forwards: string[] = [];
  const mocks: { mockRestore(): void }[] = [
    spyOn(posixHost, "installBundle").mockImplementation(async () => { throw new Error("nothing is installed here"); }),
    spyOn(SshConnection.prototype, "start").mockResolvedValue(undefined),
    spyOn(SshConnection.prototype, "close").mockImplementation(() => {}),
  ];
  cleanups.push(() => { for (const mock of mocks) mock.mockRestore(); });
  mocks.push(spyOn(SshConnection.prototype, "run").mockImplementation(async function (this: SshConnection, script: string) {
    const descriptor = bridges.get(this.target.destination)!;
    if (script.includes("uname")) return `Linux\nx86_64\n/home/fixture\n/home/fixture/.config\n/usr/bin/herdr\nbundle-ready\n${JSON.stringify(descriptor)}\n`;
    if (script.includes("socket=")) return SOCKET;
    if (script.includes("--version")) return "herdr 0.9.3";
    if (script.includes("kill -0")) return "live";
    if (script.includes('for f in "$HOME/.config/herdr-web-ui/bridges/"')) return JSON.stringify(descriptor);
    throw new Error(`Unexpected remote command: ${script}`);
  }));
  mocks.push(spyOn(SshConnection.prototype, "forward").mockImplementation(async function (this: SshConnection, local: number) {
    const at = this.target.destination;
    const descriptor = bridges.get(at)!;
    forwards.push(`${at} ${channelReady(descriptor) ? "channel" : "plain"}`);
    const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, server) {
      const authorization = request.headers.get("authorization") ?? "";
      (heard.get(at) ?? heard.set(at, []).get(at)!).push(authorization);
      if (authorization !== `Bearer ${descriptor.token}`) return new Response("unauthorized", { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === "/api/bridge") return Response.json({ ...descriptor, socket_id: "fixture:1", herdr: { version: "0.9.3", protocol: 22 } });
      if (path === "/api/session") return Response.json({ snapshot: { panes: [], workspaces: [] } });
      if (path === "/ws" && server.upgrade(request)) return;
      return new Response("not found", { status: 404 });
    }, websocket: { message() {} } });
    const front = channelReady(descriptor) ? channelInFront(http.port!, local) : tcpForward(local, http.port!);
    cleanups.push(() => http.stop(true), () => front.stop());
    return { listening: () => true, close: async () => { front.stop(); } };
  }));
  return { bridges, heard, forwards };
}

/** a bridge this app started, of this app's version, with or without a protected channel */
const bridge = (port: number, token: string, channel: boolean): BridgeDescriptor => ({
  pid: port, port, token, socket_path: SOCKET, managed_remote: true, bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION,
  birth: { platform: "linux", value: `00000000-0000-4000-8000-000000000000:${port}` }, ...(channel ? fixtureChannel(port) : {}),
});

function manager(dir: string): MachineManager {
  const made = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null));
  cleanups.push(() => made.stop());
  return made;
}

/** waits, by the manager's own events, until its PCs show what `test` asks; five seconds at most */
function until(made: MachineManager, test: (list: Machine[]) => boolean): Promise<Machine[]> {
  const { promise, resolve, reject } = Promise.withResolvers<Machine[]>();
  const deadline = AbortSignal.timeout(5_000);
  const check = () => { const list = made.list(); if (test(list)) { stop(); resolve(list); } };
  const stop = made.subscribe(check, { internal: true });
  deadline.addEventListener("abort", () => { stop(); reject(new Error(`waited in vain; PCs: ${JSON.stringify(made.list().map(({ id, state, error }) => ({ id, state, error })))}`)); }, { once: true });
  check();
  return promise;
}
const pc = (list: Machine[], id: string) => list.find((machine) => machine.id === id);

describe("the protected channel's fallback for bridges too old for it", () => {
  it("reaches an older bridge this build cannot update as before, records the PC as a fallback PC and names it on its row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-fallback-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges, heard, forwards } = pcs();
    const token = "a".repeat(64);
    bridges.set("old-pc", bridge(31001, token, false));
    const made = manager(dir);
    const warned: string[] = [];
    const warn = spyOn(console, "warn").mockImplementation((...words: unknown[]) => { warned.push(words.map(String).join(" ")); });
    cleanups.push(() => warn.mockRestore());
    const { machine_id: id } = made.setup({ destination: "old-pc" });
    const list = await until(made, (all) => pc(all, id)?.state === "connected");
    // the log names a fixed reason and this app's id for the PC, nothing the PC's registration says
    expect(warned.filter((line) => line.includes("fallback"))).toEqual([`ssh_bridge_fallback reason=no_channel machine=${id}`]);
    expect(pc(list, id)).toMatchObject({ bridge_fallback: true });
    expect(pc(list, id)?.bridge_channel).toBeUndefined();
    expect(made.fallbackPcs()).toEqual([id]);
    // today's path: the plain forward, with the bridge's token, as before the channel
    expect(forwards.every((forward) => forward === "old-pc plain")).toBe(true);
    expect(heard.get("old-pc")).toContain(`Bearer ${token}`);
  });

  it("refuses a registration without the channel once the PC's bridge has opened it, after a restart too, and sends it nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-pinned-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges, heard, forwards } = pcs();
    const token = "b".repeat(64);
    bridges.set("pinned-pc", bridge(31002, token, true));
    const first = manager(dir);
    const { machine_id: id } = first.setup({ destination: "pinned-pc" });
    expect(pc(await until(first, (all) => pc(all, id)?.state === "connected"), id)).toMatchObject({ bridge_channel: true });
    expect(first.fallbackPcs()).toEqual([]);
    await first.stop();
    // saved with the PC: what a restart reads
    expect((JSON.parse(readFileSync(join(dir, "machines.json"), "utf8")) as { id: string; bridge_channel?: true }[]).find((saved) => saved.id === id)?.bridge_channel).toBe(true);
    // the PC now registers a bridge without the channel: a rolled-back bridge, or a registration someone else wrote
    bridges.set("pinned-pc", bridge(31002, token, false));
    heard.clear();
    forwards.length = 0;
    const again = manager(dir);
    const refused = await until(again, (all) => pc(all, id)?.error === BRIDGE_CHANNEL_GONE);
    expect(pc(refused, id)?.state).not.toBe("connected");
    expect(pc(refused, id)?.bridge_fallback).toBeUndefined();
    expect(again.fallbackPcs()).toEqual([]);
    expect(forwards).toEqual([]);
    expect([...heard.values()].flat()).toEqual([]);
  });

  it("lists exactly the PCs reached through the fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-fallback-list-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges } = pcs();
    bridges.set("older", bridge(31003, "c".repeat(64), false));
    bridges.set("current", bridge(31004, "d".repeat(64), true));
    const made = manager(dir);
    // one setup at a time, as the app runs them
    const older = made.setup({ destination: "older" }).machine_id;
    await until(made, (all) => pc(all, older)?.state === "connected");
    const current = made.setup({ destination: "current" }).machine_id;
    const list = await until(made, (all) => pc(all, older)?.state === "connected" && pc(all, current)?.state === "connected");
    expect(made.fallbackPcs()).toEqual([older]);
    expect([pc(list, older)?.bridge_fallback, pc(list, current)?.bridge_fallback, pc(list, current)?.bridge_channel]).toEqual([true, undefined, true]);
  });
});
