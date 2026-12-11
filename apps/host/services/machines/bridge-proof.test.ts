import { afterEach, describe, expect, it } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { createServer } from "../../index.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { readProcessBirth } from "../../platform/process-owner.ts";
import type { PushService } from "../notify/push.ts";
import { BRIDGE_PROOF, BRIDGE_PROOF_PATH, type BridgeDescriptor } from "./bridge.ts";
import { proveBridge, registeredBridge, stopRegisteredBridge } from "./bridge-proof.ts";
import { BRIDGE_TOO_OLD, MachineActionRequired } from "./machine-setup.ts";
import { MachineManager } from "./machines.ts";
import type { SshConnection } from "./ssh.ts";

const TOKEN = "c".repeat(64);
/** what a bridge holding `token` answers, written out: HMAC-SHA256 keyed by the token over the nonce's bytes and the label */
const proofFor = (token: string, nonce: string) => createHmac("sha256", token).update(Buffer.concat([Buffer.from(nonce, "hex"), Buffer.from("ovis-bridge-proof-v1")])).digest("hex");
const nonceOf = (request: Request) => new URL(request.url).searchParams.get("nonce") ?? "";
const deadline = () => AbortSignal.timeout(5_000);

const stops: (() => unknown)[] = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });

function bridge(): string {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-bridge-proof-"));
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "owner-token", bridgeToken: TOKEN, machines: false, sidecar: false, tailscaleOwner: null });
  stops.push(async () => { await server.stop(); rmSync(stateDir, { recursive: true, force: true }); });
  return `http://127.0.0.1:${server.port}`;
}

function standIn(answer: (request: Request) => Response | Promise<Response>): { url: string; asked: Request[] } {
  const asked: Request[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => { asked.push(request); return answer(request); } });
  stops.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, asked };
}

describe("the bridge's proof route", () => {
  it("answers a fresh nonce with the proof alone, asked with no credential", async () => {
    const nonce = randomBytes(32).toString("hex");
    const response = await fetch(`${bridge()}${BRIDGE_PROOF_PATH}?nonce=${nonce}`);
    const text = await response.text();
    expect([response.status, response.headers.get("cache-control"), JSON.parse(text)]).toEqual([200, "no-store", { proof: proofFor(TOKEN, nonce) }]);
    expect(text + JSON.stringify([...response.headers])).not.toContain(TOKEN);
  });

  it("gives no proof for any other nonce, parameter or method", async () => {
    const url = bridge();
    const nonce = "ab".repeat(32);
    for (const search of ["", "?nonce=", `?nonce=${nonce.slice(2)}`, `?nonce=${nonce.toUpperCase()}`, `?nonce=${nonce}00`, `?nonce=${nonce}&nonce=${nonce}`, `?nonce=${nonce}&x=1`, `?x=1&nonce=${nonce}`]) {
      const response = await fetch(`${url}${BRIDGE_PROOF_PATH}${search}`);
      const body = await response.json() as { proof?: string; error?: { code: string } };
      expect([search, response.status, body.proof, body.error?.code]).toEqual([search, 400, undefined, "invalid_nonce"]);
    }
    const posted = await fetch(`${url}${BRIDGE_PROOF_PATH}?nonce=${nonce}`, { method: "POST" });
    expect([posted.status, (await posted.json() as { proof?: string }).proof]).toEqual([400, undefined]);
  });
});

describe("proving a bridge before its token is sent", () => {
  it("passes the bridge that holds the token, asked once with none", async () => {
    const real = bridge();
    const relay = standIn((request) => fetch(real + new URL(request.url).pathname + new URL(request.url).search));
    expect(await proveBridge(relay.url, TOKEN, deadline())).toBe(true);
    expect(relay.asked.map((request) => [new URL(request.url).pathname, request.headers.get("authorization")])).toEqual([[BRIDGE_PROOF_PATH, null]]);
    expect(relay.asked.map((request) => request.url + JSON.stringify([...request.headers])).join("\n")).not.toContain(TOKEN);
  });

  it("refuses a bridge that holds another token", async () => {
    expect(await proveBridge(bridge(), "d".repeat(64), deadline())).toBe(false);
  });

  it("refuses a proof the bridge gave for another attempt's nonce", async () => {
    const recorded = await (await fetch(`${bridge()}${BRIDGE_PROOF_PATH}?nonce=${randomBytes(32).toString("hex")}`)).json();
    expect(await proveBridge(standIn(() => Response.json(recorded)).url, TOKEN, deadline())).toBe(false);
  });

  it("refuses whatever else answers: no proof, one made without the token or without the label, a refusal, a redirect", async () => {
    const answers: ((request: Request) => Response)[] = [
      () => Response.json({}),
      () => new Response("not json"),
      (request) => Response.json({ proof: proofFor("", nonceOf(request)) }),
      (request) => Response.json({ proof: createHmac("sha256", TOKEN).update(Buffer.from(nonceOf(request), "hex")).digest("hex") }),
      (request) => Response.json({ proof: proofFor(TOKEN, nonceOf(request)).toUpperCase() }),
      () => new Response("unauthorized", { status: 401 }),
      () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:1/" } }),
    ];
    for (const answer of answers) {
      const squatter = standIn(answer);
      expect(await proveBridge(squatter.url, TOKEN, deadline())).toBe(false);
      expect(squatter.asked.map((request) => request.url + JSON.stringify([...request.headers])).join("\n")).not.toContain(TOKEN);
    }
  });
});

describe("a bridge registered before the proof", () => {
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
    expect((await opened({ managed_remote: true, bundle_version: older, bridge_proof: BRIDGE_PROOF })).forwards).toBe(1);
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

  it("stops the bridge in the one command that checks its birth, and leaves another process at that pid running", async () => {
    const spawn = () => Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const bridge = spawn(), other = spawn();
    stops.push(() => { bridge.kill(); other.kill(); });
    const birthOf = (pid: number) => {
      const reading = readProcessBirth(pid);
      if (reading.state !== "identified") throw new Error(`no birth read for ${pid}`);
      return reading.birth;
    };
    const commands: string[] = [];
    const ssh = { run: async (script: string) => { commands.push(script); return Bun.$`sh -c ${script}`.nothrow().text(); } } as unknown as SshConnection;
    const registration: BridgeDescriptor = { managed_remote: true, port: 18472, token: TOKEN, pid: bridge.pid, birth: birthOf(bridge.pid), socket_path: "/s", bridge_protocol: 1, bundle_version: "59" };
    // the bridge's registration, its pid now another process's, which started later: what a pid taken after the bridge
    // ended looks like (two processes started in the same clock tick share a birth, so the later one is written out)
    const [boot, ticks] = birthOf(other.pid).value.split(":");
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, pid: other.pid, birth: { platform: "linux", value: `${boot}:${Number(ticks) - 1}` } })).toBe(false);
    expect([other.exitCode, other.signalCode, other.killed]).toEqual([null, null, false]);
    expect(() => process.kill(other.pid, 0)).not.toThrow();
    // no recorded birth: never stopped, and nothing is run on the PC
    const asked = commands.length;
    const { birth: _, ...birthless } = registration;
    expect(await stopRegisteredBridge(ssh, "posix", birthless)).toBe(false);
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, birth: { platform: "win32", value: "1" } })).toBe(false);
    expect(commands.length).toBe(asked);
    expect(bridge.exitCode).toBeNull();
    expect(await stopRegisteredBridge(ssh, "posix", registration)).toBe(true);
    await bridge.exited;
    expect([bridge.signalCode, other.exitCode]).toEqual(["SIGTERM", null]);
    expect(commands.join("\n")).not.toContain(TOKEN);
  });
});
