/**
 * A disposable Ovis host for scripts/native-matrix.ts, one for each runtime: its own herdr server or herdr-core, state
 * folder, config folder and loopback port, in one scratch folder. The agents keep the account's home, where their
 * sign-ins are, so the environment names nothing else of the person's: no socket, session, token or Ovis address.
 * It stops only what it started, by the process it holds or one scripts/test-hc.ts proves, and keeps the folder when
 * that did not end cleanly.
 */
import { accessSync, chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { userCore } from "../packages/hc/core-socket.ts";
import { createHttpTransport, createNativeClient } from "../packages/sdk/core.ts";
import { piAgentDir } from "../apps/host/integrations/pi-ask.ts";
import type { TaskAgent } from "../packages/sdk/core.ts";
import type { MatrixHost, Runtime, TaskMatrixPorts } from "./native-matrix.ts";
import { corePids, stopTestCores } from "./test-hc.ts";

const repo = resolve(import.meta.dir, "..");
/** What a worker's shell keeps of the operator's: who they are, their language, and where their agents sign in. */
const KEPT = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "DBUS_SESSION_BUS_ADDRESS",
  "CODEX_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR"];
/** The longest unix socket path both Linux and macOS take. */
const SOCKET_MAX = 103;
const START_MS = 60_000;
const STOP_MS = 10_000;

/** The gap between two reads of a cell's bounded loops. */
const poll = (ms: number) => Bun.sleep(ms);

const runtimeBin = (runtime: Runtime): string | null => runtime === "herdr"
  ? process.env["OVIS_HERDR_BIN"] || Bun.which("herdr")
  : process.env["OVIS_HC_BIN"] || Bun.which("hc") || Bun.which("herdr-core");

export function hostEnv(runtime: Runtime, root: string, port: number, base: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of KEPT) if (base[name]) env[name] = base[name];
  return {
    ...env,
    PATH: join(root, "bin") + ":" + (base["PATH"] ?? "/usr/bin:/bin"),
    TMPDIR: join(root, "tmp"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run"),
    // a worker's `ovis sdk` reaches this host, never the one the person uses
    OVIS_URL: `http://127.0.0.1:${port}`,
    ...(runtime === "herdr" ? { HERDR_SOCKET_PATH: join(root, "run", "herdr.sock") }
      : { HC_SESSION: `matrix${process.pid}`, HC_SOCKET: join(root, "run", "hc.sock") }),
  };
}

function freePort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  void probe.stop(true);
  return port;
}

const within = (child: Bun.Subprocess, ms: number): Promise<boolean> =>
  Promise.race([child.exited.then(() => true), Bun.sleep(ms).then(() => false)]);

/** Asks our own child to end, and kills that child when it does not. Answers whether it ended by itself. */
async function endChild(child: Bun.Subprocess, ms = STOP_MS): Promise<boolean> {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  if (await within(child, ms)) return true;
  child.kill("SIGKILL");
  await child.exited;
  return false;
}

async function until(ready: () => Promise<boolean>, child: Bun.Subprocess | null, what: string): Promise<void> {
  for (const deadline = Date.now() + START_MS; !await ready().catch(() => false);) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`${what} ended before it was ready`);
    if (Date.now() > deadline) throw new Error(`${what} was not ready in ${START_MS / 1000} s`);
    await Bun.sleep(100);
  }
}

function client(url: string, token?: string) {
  const transport = createHttpTransport({ url, token });
  return {
    client: createNativeClient({ transport }),
    async runtime(signal: AbortSignal): Promise<string | undefined> {
      const response = await transport.fetch("/api/health?scope=bridge", { method: "GET", signal });
      return response.ok ? (await response.json() as { runtime?: string }).runtime : undefined;
    },
  };
}

function logged(root: string, name: string, argv: string[], env: Record<string, string>): Bun.Subprocess {
  const log = openSync(join(root, name), "a", 0o600);
  // detached: a Ctrl+C in the terminal reaches the runner alone, which then stops these in order
  try { return Bun.spawn(argv, { cwd: repo, env, stdin: "ignore", stdout: log, stderr: log, detached: true }); }
  finally { closeSync(log); }
}

/** Starts the runtime. The answer stops it, and says whether it ended cleanly. */
async function startRuntime(runtime: Runtime, bin: string, root: string, env: Record<string, string>): Promise<() => Promise<boolean>> {
  if (runtime === "herdr") {
    mkdirSync(join(root, "config", "herdr"), { mode: 0o700 });
    writeFileSync(join(root, "config", "herdr", "config.toml"), "[update]\nversion_check = false\nmanifest_check = false\n");
    const server = logged(root, "runtime.log", [bin, "server"], env);
    const stop = async () => {
      if (server.exitCode === null && server.signalCode === null) {
        await Bun.spawn([bin, "server", "stop"], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: STOP_MS }).exited;
        if (await within(server, STOP_MS)) return true;
      }
      return endChild(server);
    };
    try { await until(() => Promise.resolve(existsSync(env["HERDR_SOCKET_PATH"]!)), server, "herdr"); }
    catch (error) { await stop(); throw error; }
    return stop;
  }
  if (userCore(env)) throw new Error("the matrix core would be the person's own");
  const core = { env, pids: [] as number[] };
  const stop = async () => {
    const left = await stopTestCores(bin, [core]);
    return !left.killed.length && !left.unproven.length && !left.socketsLeft.length;
  };
  try {
    const exit = await logged(root, "runtime.log", [bin, "server", "start"], env).exited;
    if (exit !== 0) throw new Error(`herdr-core did not start (exit ${exit})`);
    core.pids = await corePids(bin, env);
  } catch (error) { await stop(); throw error; }
  return stop;
}

/** A folder the operator named must exist: it may be one their agents already trust. */
function workFolder(root: string, named: string | undefined): string {
  if (!named) {
    const made = join(root, "work");
    mkdirSync(made, { mode: 0o700 });
    return made;
  }
  if (!isAbsolute(named) || !statSync(named).isDirectory()) throw new Error("OVIS_MATRIX_FOLDER must be an absolute path to a folder");
  accessSync(named, constants.R_OK);
  return realpathSync(named);
}

/** Outside /tmp and TMPDIR, which some agents' sandboxes may write to without asking. */
function scratchRoot(): string {
  const base = join(homedir(), ".cache");
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, "ovm-")));
  if (Buffer.byteLength(join(root, "run", "herdr.sock")) > SOCKET_MAX) {
    rmSync(root, { recursive: true, force: true });
    throw new Error("the home folder's path is too long for a unix socket");
  }
  return root;
}

function given(url: string, token: string | undefined, folder: string | undefined): MatrixHost {
  const root = scratchRoot();
  try {
    return { ...client(url, token), folder: workFolder(root, folder), scratch: root,
      close: () => { rmSync(root, { recursive: true, force: true }); return Promise.resolve(null); } };
  } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
}

export async function ownHost(runtime: Runtime, folder?: string): Promise<MatrixHost> {
  const bin = runtimeBin(runtime);
  if (!bin) throw new Error(`no ${runtime} program`);
  const root = scratchRoot();
  let stopRuntime: (() => Promise<boolean>) | undefined;
  let host: Bun.Subprocess | undefined;
  const close = async (): Promise<string | null> => {
    const hostEnded = !host || await endChild(host);
    const runtimeEnded = !stopRuntime || await stopRuntime().catch(() => false);
    if (!hostEnded || !runtimeEnded) return `kept ${root}`;
    rmSync(root, { recursive: true, force: true });
    return null;
  };
  try {
    for (const name of ["bin", "config", "state", "run", "tmp", "ovis"]) mkdirSync(join(root, name), { mode: 0o700 });
    const work = workFolder(root, folder);
    // The host installs its skills into the home at each start unless this record says they were removed: leave the person's as they are.
    mkdirSync(join(root, "config", "ovis"), { mode: 0o700 });
    writeFileSync(join(root, "config", "ovis", "agent-skills.json"), JSON.stringify({ removed: true, created: [] }) + "\n");
    const command = join(root, "bin", "ovis");
    const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
    writeFileSync(command, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(repo, "apps/cli/main.ts"))} "$@"\n`);
    chmodSync(command, 0o700);
    const port = freePort();
    const env = hostEnv(runtime, root, port);
    stopRuntime = await startRuntime(runtime, bin, root, env);
    const api = client(env["OVIS_URL"]!);
    const start = async () => {
      const child = host = logged(root, "host.log", [process.execPath, join(repo, "apps/host/index.ts")], {
        ...env, OVIS_STATE_DIR: join(root, "ovis"), OVIS_RUNTIME: runtime, HOST: "127.0.0.1", PORT: String(port),
        OVIS_ACCOUNT_SERVICE_URL: "off", OVIS_TELEMETRY: "0", OVIS_CODEX_THREAD_ID: "0",
        ...(runtime === "herdr" ? { HERDR_SOCKET: env["HERDR_SOCKET_PATH"]!, OVIS_HERDR_BIN: bin } : { OVIS_HC_BIN: bin }),
      });
      await until(async () => await api.runtime(AbortSignal.timeout(2_000)) === runtime, child, "the Ovis host");
    };
    await start();
    return { ...api, folder: work, scratch: root, close, async restart() {
      if (!await endChild(host!)) throw new Error("the Ovis host did not stop");
      await start();
    } };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Pi names its conversation only through Ovis's extension, which the person installs. */
const agentGap = (agent: TaskAgent): string | null =>
  agent === "pi" && !existsSync(join(piAgentDir(), "extensions", "herdr-web-ui.js")) ? "pi_extension_missing" : null;

export const livePorts: TaskMatrixPorts = {
  installed: agent => !!Bun.which(agent),
  unsupported: agentGap,
  runtimeInstalled: runtime => !!runtimeBin(runtime),
  open: async (runtime, url) => url ? given(url, process.env["OVIS_MATRIX_TOKEN"], process.env["OVIS_MATRIX_FOLDER"])
    : ownHost(runtime, process.env["OVIS_MATRIX_FOLDER"]),
  emit: item => console.log(JSON.stringify(item)),
  pause: poll,
};
