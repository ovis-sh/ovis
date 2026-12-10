/**
 * What MachineManager.prepare asks of an SSH PC, in order, for each kind of connect: the host's calls, the commands
 * run over SSH, the ports forwarded, the bridge's answers read and the setup stages shown, then how it ends. It pins
 * prepare before its phases, setup, the update flow and the members that never read the manager move out (CUTS 8.3,
 * unit 4): a step reordered, dropped or added there changes a row.
 *
 * Only the edges are stand-ins: the host's calls, the SSH connection and the bridge's HTTP answers. Everything the
 * manager does between them is its own code.
 */
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type Machine, type SetupJob, type SshTarget } from "../../../../packages/protocol/machines.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push.ts";
import { WAITING_FOR_WINDOWS_LOGIN } from "../../herdr-host/windows-herdr-start.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { MachineManager } from "./machines.ts";
import * as remoteHost from "./remote-host.ts";
import type { HostInspection, RemoteHost } from "./remote-host.ts";

const HOME = "/home/fixture";
const DEFAULT_SOCKET = `${HOME}/.config/herdr/herdr.sock`;
const CORE_SOCKET = `${HOME}/.local/state/ovis/herdr-core.sock`;
const SOCKET_ID = "64769:1234";
const token = (n: number) => String(n).repeat(64).slice(0, 64);
const bridge = (fields: Partial<BridgeDescriptor> = {}): BridgeDescriptor => ({
  socket_path: DEFAULT_SOCKET, pid: 4100, port: 41000, token: token(1), bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, managed_remote: true, ...fields,
});
const olderBundle = String(Number(REMOTE_BUNDLE_VERSION) - 1);

interface Scenario {
  /** the PC as the dialog or the saved row names it */
  target?: Partial<SshTarget>;
  kind?: RemoteHost["kind"];
  /** a setup job, else a reconnect */
  job?: { update?: boolean; auto?: boolean; accountAdd?: boolean };
  /** registered bridges, and the one a start registers */
  listed: BridgeDescriptor[];
  started?: BridgeDescriptor;
  bundleReady?: boolean;
  herdrPath?: string;
  /** pids alive before a stop; a stopped one is gone */
  alive?: number[];
  notice?: string;
  /** what a registered bridge's /api/bridge says of itself */
  identity?: (descriptor: BridgeDescriptor) => Record<string, unknown>;
  updates?: Record<string, unknown>;
}

const managedIdentity = (descriptor: BridgeDescriptor) => ({ ...descriptor, socket_id: SOCKET_ID, herdr: { protocol: 22, version: "0.9.3", runtime: "herdr" } });
const coreIdentity = (descriptor: BridgeDescriptor) => ({ ...descriptor, socket_id: SOCKET_ID, herdr: { protocol: 22, version: "0.1.17", runtime: "herdr-core" }, found_herdr_sessions: [] });

const SCENARIOS: Record<string, Scenario> = {
  "reconnect to a live bridge": { listed: [bridge()], alive: [4100] },
  "reconnect after the bridge died": { listed: [bridge()], started: bridge({ pid: 4200, port: 42000, token: token(2) }) },
  "setup on a PC with nothing installed": { job: { auto: true }, listed: [], bundleReady: false, started: bridge({ pid: 4200, port: 42000, token: token(2) }) },
  "update of an older bridge": { job: { update: true, auto: true }, listed: [bridge({ bundle_version: olderBundle })], alive: [4100], started: bridge({ pid: 4200, port: 42000, token: token(2) }) },
  "reconnect to the PC's own Ovis": {
    target: { own_ovis: CORE_SOCKET }, listed: [bridge({ socket_path: CORE_SOCKET, managed_remote: false })], alive: [4100], identity: coreIdentity,
  },
  "the PC's own Ovis is older": {
    listed: [bridge({ managed_remote: false, bundle_version: olderBundle })], alive: [4100], updates: { managed: false },
  },
  "an account add": { job: { accountAdd: true }, listed: [bridge({ managed_remote: false, recover_socket: `${HOME}/.config/ovis/recover.sock` })], alive: [4100] },
  "a Windows PC waiting for its sign-in": { kind: "windows", job: { update: true, auto: true }, listed: [], notice: WAITING_FOR_WINDOWS_LOGIN },
};

let dir = "";
let steps: string[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "machine-prepare-order-")); steps = []; });
afterEach(() => { mock.restore(); rmSync(dir, { recursive: true, force: true }); });
afterAll(() => mock.restore());

/** one SSH command by what it asks, never its text: a command reworded keeps its row */
const asked = (command: string) => command.includes("herdr-web-ui/bridges") ? "registration" : command.includes("confined()") ? "confined socket" : command.includes("test -S") ? "served socket" : "other";

async function connect(name: string): Promise<string[]> {
  const scenario = SCENARIOS[name]!;
  const target: SshTarget = { destination: "fixture", ...scenario.target };
  const expectedSocket = scenario.target?.own_ovis ?? DEFAULT_SOCKET;
  const alive = new Set(scenario.alive ?? []);
  let registered = [...scenario.listed];
  const inspection: HostInspection = {
    platform: scenario.kind === "windows" ? "win32-x64" : "linux-x64", home: HOME, herdrPath: scenario.herdrPath ?? "/usr/local/bin/herdr", expectedSocket, defaultSocket: DEFAULT_SOCKET,
    bundleReady: scenario.bundleReady ?? true, bundleOlder: false, descriptors: registered, runtimeDir: `${HOME}/.local/share/ovis/runtime`, registryDir: `${HOME}/.config/herdr-web-ui/bridges`,
  };
  const host: RemoteHost = {
    kind: scenario.kind ?? "posix", bundleDescription: "bundle", logHint: "log",
    inspect: async () => inspection,
    herdrVersion: async () => { steps.push("host.herdrVersion"); return "herdr 0.9.3"; },
    alive: async (_ssh, pid) => { steps.push(`host.alive ${pid}`); return alive.has(pid); },
    authorizeKey: async () => { steps.push("host.authorizeKey"); },
    installBundle: async (_ssh, platform) => { steps.push(`host.installBundle ${platform}`); },
    stop: async (_ssh, pid) => { steps.push(`host.stop ${pid}`); alive.delete(pid); },
    start: async (_ssh, options) => {
      steps.push(`host.start ${Object.keys(options).filter((key) => key !== "inspection").sort().join(",")}`);
      if (scenario.started) { registered = [...registered.filter((d) => d.pid !== scenario.started!.pid), scenario.started]; alive.add(scenario.started.pid); }
    },
    startupNotice: async () => { steps.push("host.startupNotice"); return scenario.notice ?? null; },
    foundSessions: async () => { steps.push("host.foundSessions"); return null; },
    chosenSocketStatus: async (_ssh, _inspection, socket) => { steps.push(`host.chosenSocketStatus ${socket}`); return "usable"; },
    discoverSessions: async () => { steps.push("host.discoverSessions"); return []; },
    descriptors: async () => { steps.push("host.descriptors"); return registered; },
  };
  spyOn(remoteHost, "detectHost").mockImplementation(async () => { steps.push("detectHost"); return { host, inspection }; });
  const byPort = new Map<number, BridgeDescriptor>();
  const ssh = {
    usedSecret: false,
    connected: () => true,
    close() {},
    run: async (command: string) => {
      const what = asked(command);
      steps.push(`ssh.run ${what}`);
      if (what === "registration") return JSON.stringify(registered.find((d) => command.includes(String(d.pid))) ?? {});
      if (what === "confined socket") return `${SOCKET_ID}\n`;
      return "";
    },
    forward: async (local: number, remote: number) => {
      steps.push(`ssh.forward ${remote}`);
      const descriptor = registered.find((d) => d.port === remote);
      if (descriptor) byPort.set(local, descriptor);
    },
  };
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    steps.push(`fetch ${url.pathname}${url.search}`);
    const descriptor = byPort.get(Number(url.port));
    if (url.pathname === "/api/bridge" && descriptor) return Response.json((scenario.identity ?? managedIdentity)(descriptor));
    if (url.pathname === "/api/updates") return Response.json(scenario.updates ?? {});
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch);

  const manager = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null), async () => { throw new Error("isolated"); });
  const internals = manager as unknown as {
    runtime(machine: Machine): { machine: Machine; ssh?: unknown; generation: number; endpoint?: { url: string } };
    prepare(runtime: unknown, job?: unknown): Promise<void>;
    stage(job: unknown, phase: string, step: unknown): void;
  };
  const stage = internals.stage.bind(manager);
  spyOn(internals, "stage").mockImplementation((job: unknown, phase: string, step: unknown) => {
    steps.push(`stage ${phase} ${typeof step === "string" ? step : (step as { code: string }).code}`);
    stage(job, phase, step);
  });
  const runtime = internals.runtime({ id: "12345678-1234-1234-1234-123456789abc", name: "fixture", kind: "ssh", enabled: true, state: "connecting", target, snapshot: null, error: null });
  runtime.ssh = ssh;
  runtime.generation = 1;
  const job = scenario.job && {
    update: scenario.job.update === true, auto: scenario.job.auto === true,
    public: { id: "job-1", machine_id: runtime.machine.id, target, phase: "checking", step: "", step_code: null, challenge: null, installations: [], error: null, ssh_output: null, progress: null } satisfies SetupJob,
    abort: new AbortController(), stageStartedAt: 0, finished: Promise.resolve(),
    ...(scenario.job.accountAdd ? { accountAdd: {} } : {}),
  };
  try {
    await internals.prepare(runtime, job);
    steps.push(`connected ${runtime.endpoint ? "with an endpoint" : "without an endpoint"}`);
  } catch (error) {
    const action = (error as { action?: string }).action;
    steps.push(`refused${action ? ` ${action}` : ""}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await manager.stop();
  }
  return steps;
}

const EXPECTED: Record<string, string[]> = {
  "reconnect to a live bridge": [
    "detectHost",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch /api/bridge",
    "connected with an endpoint",
  ],
  "reconnect after the bridge died": [
    "detectHost",
    "host.herdrVersion",
    "host.alive 4100",
    "host.start herdrPath,session",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch /api/bridge",
    "connected with an endpoint",
  ],
  "setup on a PC with nothing installed": [
    "detectHost",
    "host.herdrVersion",
    "stage installing install_bundle",
    "host.installBundle linux-x64",
    "stage starting start_bridge",
    "host.start herdrPath,session",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch /api/bridge",
    "connected with an endpoint",
  ],
  "update of an older bridge": [
    "detectHost",
    "host.herdrVersion",
    "host.alive 4100",
    "stage installing install_bundle",
    "host.installBundle linux-x64",
    "ssh.forward 41000",
    "fetch /api/bridge",
    "stage starting restart_bridge",
    "host.stop 4100",
    "host.alive 4100",
    "stage starting start_bridge",
    "host.start herdrPath,session",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch /api/bridge",
    "connected with an endpoint",
  ],
  "reconnect to the PC's own Ovis": [
    "detectHost",
    "host.alive 4100",
    "ssh.run registration",
    "ssh.forward 41000",
    "fetch /api/bridge?discover=herdr",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch /api/bridge",
    "ssh.run registration",
    "ssh.run confined socket",
    "connected with an endpoint",
  ],
  "the PC's own Ovis is older": [
    "detectHost",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch /api/updates",
    "fetch /api/access",
    "refused setup: This socket uses an independently managed web server. Update it through its own Settings, then reconnect; it was left running. It cannot be updated from here: That PC's Ovis does not update itself: it was not started by its updater.",
  ],
  "an account add": [
    "detectHost",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch /api/bridge",
    "connected with an endpoint",
  ],
  "a Windows PC waiting for its sign-in": [
    "detectHost",
    "host.herdrVersion",
    "stage installing install_bundle",
    "host.installBundle win32-x64",
    "stage starting start_bridge",
    "host.start herdrPath,session",
    "host.descriptors",
    "host.foundSessions",
    "host.startupNotice",
    "refused windows_login: Waiting for Windows sign-in on this PC.",
  ],
};

test.each(Object.keys(SCENARIOS))("prepare asks the PC in the same order: %s", async (name: string) => {
  expect(await connect(name)).toEqual(EXPECTED[name]!);
});
