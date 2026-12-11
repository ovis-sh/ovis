import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, type Machine, REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { channelReady } from "./bridge-proof.ts";
import { BRIDGE_CHANNEL_GONE, registryUnsafe } from "./machine-setup.ts";
import { registryLine, channelInFront, fixtureChannel, tcpForward } from "./machine-tunnel.fixture.ts";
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
  /** what each forward ever opened carried, in the order they were opened (never cleared): whose request is whose */
  const carried: string[][] = [];
  /** each PC's sshd host key, by destination: a PC reached at another address answers with the same one */
  const hostKeys = new Map<string, string>();
  /** destinations whose forward something else answers with bytes no channel speaks */
  const junk = new Set<string>();
  /** destinations whose registry path the PC says is not safe to read (remote-host.ts POSIX_REGISTRATIONS) */
  const unsafe = new Map<string, string>();
  /** what each PC's folder older releases used holds (remote-host.ts legacyDescriptors), and which PCs were asked for it */
  const legacy = new Map<string, BridgeDescriptor>();
  const legacyAsked: string[] = [];
  /** how many pins the store held when each PC's bridge was first asked something */
  const pinsAtFirstAsk = new Map<string, number>();
  let pinsFile = "";
  const mocks: { mockRestore(): void }[] = [
    spyOn(posixHost, "installBundle").mockImplementation(async () => { throw new Error("nothing is installed here"); }),
    spyOn(SshConnection.prototype, "start").mockResolvedValue(undefined),
    spyOn(SshConnection.prototype, "close").mockImplementation(() => {}),
  ];
  cleanups.push(() => { for (const mock of mocks) mock.mockRestore(); });
  mocks.push(spyOn(SshConnection.prototype, "run").mockImplementation(async function (this: SshConnection, script: string) {
    const descriptor = bridges.get(this.target.destination)!;
    const key = hostKeys.get(this.target.destination) ?? `ssh-ed25519 AAAA${this.target.destination}`;
    const registrations = unsafe.has(this.target.destination) ? `UNSAFE ${unsafe.get(this.target.destination)}` : descriptor ? registryLine(descriptor) : "";
    if (script.includes(".config/herdr-web-ui/bridges/")) {
      legacyAsked.push(this.target.destination);
      const old = legacy.get(this.target.destination);
      return old ? registryLine(old) : "";
    }
    if (script.startsWith("ovis_uid=")) return descriptor ? registryLine(descriptor) : "";
    if (script.includes("uname")) return `Linux\nx86_64\n/home/fixture\n/home/fixture/.config\n/usr/bin/herdr\nbundle-ready\nhostkey ${key}\nlogin fixture\n${registrations}\n`;
    if (script.includes("socket=")) return SOCKET;
    if (script.includes("--version")) return "herdr 0.9.3";
    if (script.includes("kill -0")) return "live";
    throw new Error(`Unexpected remote command: ${script}`);
  }));
  mocks.push(spyOn(SshConnection.prototype, "forward").mockImplementation(async function (this: SshConnection, local: number) {
    const at = this.target.destination;
    const descriptor = bridges.get(at) ?? legacy.get(at)!;
    forwards.push(`${at} ${channelReady(descriptor) ? "channel" : "plain"}`);
    const thisForward: string[] = [];
    carried.push(thisForward);
    if (junk.has(at)) {
      const squatter = Bun.listen({ hostname: "127.0.0.1", port: local, socket: { data(socket) { socket.write("\x00\x00\x00\x05\x09junk"); } } });
      cleanups.push(() => squatter.stop(true));
      return { listening: () => true, close: async () => { squatter.stop(true); } };
    }
    const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, server) {
      if (pinsFile && !pinsAtFirstAsk.has(at)) pinsAtFirstAsk.set(at, existsSync(pinsFile) ? readdirSync(pinsFile).length : 0);
      const authorization = request.headers.get("authorization") ?? "";
      (heard.get(at) ?? heard.set(at, []).get(at)!).push(authorization);
      thisForward.push(authorization);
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
  return { bridges, heard, forwards, carried, hostKeys, junk, unsafe, legacy, legacyAsked, pinsAtFirstAsk, watchPins: (dir: string) => { pinsFile = join(dir, "bridge-pins"); } };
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
    expect(made.fallbackPcs()).toEqual([id]);
    // today's path: the plain forward, with the bridge's token, as before the channel
    expect(forwards.every((forward) => forward === "old-pc plain")).toBe(true);
    expect(heard.get("old-pc")).toContain(`Bearer ${token}`);
  });

  it("refuses a registration without the channel once the PC's bridge has opened it, after a restart too, and sends it nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-pinned-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges, forwards, carried } = pcs();
    const token = "b".repeat(64);
    bridges.set("pinned-pc", bridge(31002, token, true));
    const first = manager(dir);
    const { machine_id: id } = first.setup({ destination: "pinned-pc" });
    await until(first, (all) => pc(all, id)?.state === "connected");
    expect(first.fallbackPcs()).toEqual([]);
    await first.stop();
    // saved apart from the PC: what a restart reads
    expect(readdirSync(join(dir, "bridge-pins"))).toHaveLength(1);
    // the PC now registers a bridge without the channel: a rolled-back bridge, or a registration someone else wrote
    bridges.set("pinned-pc", bridge(31002, token, false));
    // the first manager's own channel may still deliver a request it sent before it stopped: only what the restarted one
    // opens counts here
    const openedBefore = carried.length;
    forwards.length = 0;
    const again = manager(dir);
    const refused = await until(again, (all) => pc(all, id)?.error === BRIDGE_CHANNEL_GONE);
    expect(pc(refused, id)?.state).not.toBe("connected");
    expect(pc(refused, id)?.bridge_fallback).toBeUndefined();
    expect(again.fallbackPcs()).toEqual([]);
    expect(forwards).toEqual([]);
    expect(carried.slice(openedBefore).flat()).toEqual([]);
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
    expect([pc(list, older)?.bridge_fallback, pc(list, current)?.bridge_fallback]).toEqual([true, undefined]);
  });

  /** a manager on `dir` that connected `destination`'s bridge through its channel once, then stopped */
  async function pinnedOnce(dir: string, fixture: ReturnType<typeof pcs>, destination: string, token: string): Promise<string> {
    fixture.bridges.set(destination, bridge(31010, token, true));
    const first = manager(dir);
    const { machine_id: id } = first.setup({ destination });
    await until(first, (all) => pc(all, id)?.state === "connected");
    await first.stop();
    return id;
  }
  const temporary = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `ovis-bridge-${name}-`)); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

  it("saves the pin before the first request that carries a credential", async () => {
    const dir = temporary("pin-first");
    const fixture = pcs();
    fixture.watchPins(dir);
    await pinnedOnce(dir, fixture, "first-pc", "e".repeat(64));
    expect(fixture.pinsAtFirstAsk.get("first-pc")).toBe(1);
  });

  it("sends nothing when the pin cannot be saved", async () => {
    const dir = temporary("pin-unsaved");
    const fixture = pcs();
    // a file where the pins folder goes: nothing can be added to it
    writeFileSync(join(dir, "bridge-pins"), "");
    fixture.bridges.set("unsaved-pc", bridge(31011, "f".repeat(64), true));
    const made = manager(dir);
    const job = made.setup({ destination: "unsaved-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)?.phase).toBe("failed");
    expect([...fixture.heard.values()].flat()).toEqual([]);
    expect(fixture.forwards).toEqual([]);
  });

  it("keeps the pin of a bridge that advertised the channel even when its handshake failed", async () => {
    const dir = temporary("pin-failed");
    const fixture = pcs();
    const token = "1".repeat(64);
    fixture.bridges.set("squatted-pc", bridge(31012, token, true));
    fixture.junk.add("squatted-pc");
    const first = manager(dir);
    const job = first.setup({ destination: "squatted-pc" });
    await until(first, () => ["failed", "connected"].includes(first.job(job.id)?.phase ?? ""));
    expect(first.job(job.id)?.phase).toBe("failed");
    await first.stop();
    fixture.junk.delete("squatted-pc");
    fixture.bridges.set("squatted-pc", bridge(31012, token, false));
    fixture.forwards.length = 0;
    const again = manager(dir);
    const retry = again.setup({ destination: "squatted-pc" });
    await until(again, () => ["failed", "connected"].includes(again.job(retry.id)?.phase ?? ""));
    expect(again.job(retry.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect([fixture.forwards, [...fixture.heard.values()].flat()]).toEqual([[], []]);
  });

  it("refuses a PC removed and added again under a new id, or reached at another address, once its bridge advertised the channel", async () => {
    const dir = temporary("pin-readded");
    const fixture = pcs();
    const token = "2".repeat(64);
    const firstId = await pinnedOnce(dir, fixture, "readded-pc", token);
    const made = manager(dir);
    made.remove(firstId);
    fixture.bridges.set("readded-pc", bridge(31010, token, false));
    const readded = made.setup({ destination: "readded-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(readded.id)?.phase ?? ""));
    expect(made.job(readded.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect(readded.machine_id).not.toBe(firstId);
    // the same PC at another address: its sshd answers with the same host key
    fixture.hostKeys.set("readded-pc.lan", "ssh-ed25519 AAAAreadded-pc");
    fixture.bridges.set("readded-pc.lan", bridge(31010, token, false));
    const elsewhere = made.setup({ destination: "readded-pc.lan" });
    await until(made, () => ["failed", "connected"].includes(made.job(elsewhere.id)?.phase ?? ""));
    expect(made.job(elsewhere.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect([...fixture.heard.values()].flat().filter((sent) => sent !== `Bearer ${token}`)).toEqual([]);
  });

  it("refuses the same PC listed by herdr once its bridge advertised the channel", async () => {
    const dir = temporary("pin-profile");
    const fixture = pcs();
    const token = "3".repeat(64);
    const savedId = await pinnedOnce(dir, fixture, "profile-pc", token);
    fixture.bridges.set("profile-pc", bridge(31010, token, false));
    const made = manager(dir);
    // the PC as herdr lists it, and no longer as a PC added here
    made.remove(savedId);
    // only what this manager opens counts: the first one's channel may still deliver a request it sent before it stopped
    const openedBefore = fixture.carried.length;
    made.watchHerdrProfiles(async () => [{ id: "herdr-profile-1", label: "From herdr", enabled: true, target: { destination: "profile-pc" } }], 60_000);
    // herdr's PC waits for the person's first connect, which is what connects it here
    const listed = (await until(made, (all) => all.some((machine) => machine.herdr_profile_id === "herdr-profile-1"))).find((machine) => machine.herdr_profile_id === "herdr-profile-1")!;
    const job = made.setup({ destination: "profile-pc", machine_id: listed.id });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect(fixture.carried.slice(openedBefore).flat()).toEqual([]);
  });

  it("keeps the pin when an older release rewrites the list of PCs, or another manager writes a stale one", async () => {
    const dir = temporary("pin-rewritten");
    const fixture = pcs();
    const token = "4".repeat(64);
    // a second manager on the same folder, started before the pin, which writes the list as it knew it
    const stale = manager(dir);
    const id = await pinnedOnce(dir, fixture, "rewritten-pc", token);
    fixture.bridges.set("stale-pc", bridge(31013, "5".repeat(64), false));
    const staleJob = stale.setup({ destination: "stale-pc" });
    await until(stale, () => ["failed", "connected"].includes(stale.job(staleJob.id)?.phase ?? ""));
    await stale.stop();
    // an older release keeps only the fields it knows
    const saved = JSON.parse(readFileSync(join(dir, "machines.json"), "utf8")) as { id: string; name: string; enabled: boolean; target: unknown }[];
    writeFileSync(join(dir, "machines.json"), JSON.stringify(saved.map(({ id: savedId, name, enabled, target }) => ({ id: savedId, name, enabled, target }))));
    fixture.bridges.set("rewritten-pc", bridge(31010, token, false));
    // only what the restarted manager opens counts, as above
    const openedBefore = fixture.carried.length;
    const again = manager(dir);
    if (saved.some((row) => row.id === id)) {
      // still listed: it reconnects by itself when the app starts
      await until(again, (all) => pc(all, id)?.error === BRIDGE_CHANNEL_GONE);
    } else {
      const retry = again.setup({ destination: "rewritten-pc" });
      await until(again, () => ["failed", "connected"].includes(again.job(retry.id)?.phase ?? ""));
      expect(again.job(retry.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    }
    expect(fixture.carried.slice(openedBefore).flat()).toEqual([]);
  });

  it("refuses a PC whose registrations another account could change, with the path, taking no fallback and sending no token", async () => {
    const dir = temporary("registry-unsafe");
    const fixture = pcs();
    const path = "/home/fixture/.config/herdr-web-ui/bridges/a1.json";
    fixture.bridges.set("unsafe-pc", bridge(31014, "6".repeat(64), false));
    fixture.unsafe.set("unsafe-pc", path);
    const made = manager(dir);
    const job = made.setup({ destination: "unsafe-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)).toMatchObject({ phase: "failed", error: registryUnsafe(path) });
    expect(made.fallbackPcs()).toEqual([]);
    expect([fixture.forwards, [...fixture.heard.values()].flat()]).toEqual([[], []]);
  });

  it("reaches an older bridge registered only in the old folder, on a PC that never advertised the channel, as before", async () => {
    const dir = temporary("legacy-only");
    const fixture = pcs();
    const token = "7".repeat(64);
    fixture.legacy.set("older-pc", bridge(31015, token, false));
    const made = manager(dir);
    const { machine_id: id } = made.setup({ destination: "older-pc" });
    await until(made, (all) => pc(all, id)?.state === "connected");
    expect(fixture.legacyAsked).toContain("older-pc");
    expect(made.fallbackPcs()).toEqual([id]);
    expect(fixture.heard.get("older-pc")).toContain(`Bearer ${token}`);
  });

  it("never reads the old folder on a PC whose bridge advertised the channel, and sends nothing to what is there", async () => {
    const dir = temporary("legacy-pinned");
    const fixture = pcs();
    await pinnedOnce(dir, fixture, "pinned-legacy-pc", "8".repeat(64));
    fixture.bridges.delete("pinned-legacy-pc");
    // the old folder's entry has a token of its own, so nothing the pinning connection sent can pass for it
    const oldToken = "5".repeat(64);
    fixture.legacy.set("pinned-legacy-pc", bridge(31010, oldToken, false));
    fixture.legacyAsked.length = 0;
    const made = manager(dir);
    const job = made.setup({ destination: "pinned-legacy-pc" });
    // with nothing in this app's folder it goes on to start a bridge of its own, which waits for the person's approval
    await until(made, () => ["approval", "failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)?.phase).not.toBe("connected");
    expect([fixture.legacyAsked, [...fixture.heard.values()].flat().filter((sent) => sent === `Bearer ${oldToken}`)]).toEqual([[], []]);
  });

  it("takes this app's own folder over the old folder's entry for the same socket, whose token is never sent", async () => {
    const dir = temporary("legacy-shadowed");
    const fixture = pcs();
    const strictToken = "9".repeat(64), oldToken = "6".repeat(64);
    fixture.bridges.set("both-pc", bridge(31016, strictToken, true));
    fixture.legacy.set("both-pc", bridge(31017, oldToken, false));
    const made = manager(dir);
    const { machine_id: id } = made.setup({ destination: "both-pc" });
    await until(made, (all) => pc(all, id)?.state === "connected");
    expect(made.fallbackPcs()).toEqual([]);
    expect([...fixture.heard.values()].flat().filter((sent) => sent === `Bearer ${oldToken}`)).toEqual([]);
  });
});
