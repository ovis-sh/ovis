/**
 * `ovis start`: the port, the server's launcher started and recorded, and the Rust launcher's handover.
 */
import { readProcessBirth } from "../host/platform/process-owner.ts";
import { COMPILED, entryCommand, ROOT as SERVER_ROOT } from "../host/platform/entries.ts";
import { launcherPaths, ovisLauncherBin } from "../host/services/updates/launcher-bin.ts";
import { compareVersions } from "../host/services/updates/release-notes.ts";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join } from "node:path";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import { canServe, FALLBACK_PORTS, freePort, savedPort } from "./plugin-port.ts";
import { APP_STATE_DIR, CONFIG_DIR, CONFIG_FILES, configuredSocket, env, followSavedPort, host, ipv6Loopback, LOG_FILE, machineProfile, movePort, origin, OWNER_FILE, PATH_KEY, PID_FILE, port, PORT_FILE, portSet, REQUESTED_STATE_DIR, ROOT, settleStateDir, STATE_DIR, warnShadowed } from "./plugin-context.ts";
import { forgetServer, provedServer, recordedPid, recordedServer, takeTurn, writeRecord } from "./plugin-record.ts";
import { type AppHealth, appHealth, bridgeHealth, health, healthError } from "./plugin-server.ts";
import { expectedHerdrSocket, socketConflict } from "./plugin-herdr-socket.ts";
import { stopSpawned } from "./plugin-stop.ts";

const READY_TIMEOUT_MS = 20_000;

/**
 * herdr's PATH plus where the one-line installer (install.sh) puts Bun, Node and herdr: herdr may
 * have been started from a shell that has none of them, and the server spawns `node` for every
 * terminal. Appended, so a Node the user chose (nvm, Homebrew) still comes first.
 */
function toolPath(): string {
  const current = (env[PATH_KEY] ?? "").split(delimiter).filter(Boolean);
  const home = homedir();
  const extra = [join(home, ".bun", "bin"), join(home, ".local", "bin"), join(home, ".local", "share", "ovis", "node", "bin"), join(home, ".local", "share", "herdr-web-ui", "node", "bin")];
  return [...current, ...extra.filter((dir) => existsSync(dir) && !current.includes(dir))].join(delimiter);
}

function reportAlreadyRunning(running: AppHealth | null): number {
  const conflict = socketConflict(running?.herdrRuntime);
  if (conflict !== null) {
    // in server.log too: on Windows the start runs in a hidden console, and scripts/plugin.ps1 shows that log's tail
    mkdirSync(STATE_DIR, { recursive: true });
    return failStart(conflict);
  }
  process.stdout.write(`Ovis already running at ${origin}\n`);
  return 0;
}

/**
 * A start's failure, in full to herdr's plugin log and in one line to server.log: the Windows
 * launcher runs this in a hidden console, so the log is all it can show. A start that opened its
 * server's log passes that handle, so the line stays with its run if the log has moved meanwhile.
 */
function failStart(message: string, detail = "", log: number | string = LOG_FILE): number {
  process.stderr.write(`${message}${detail}\n`);
  appendFileSync(log, `start: ${message}\n`);
  return 1;
}

const LOG_TAIL_BYTES = 64 * 1024;

/** Read through the start's own handle, so a log another start has moved meanwhile is still this run's. */
function logSince(log: number, offset: number): string {
  const size = fstatSync(log).size;
  const from = Math.max(offset, size - LOG_TAIL_BYTES);
  const bytes = Buffer.alloc(Math.max(0, size - from));
  let text = bytes.subarray(0, readSync(log, bytes, 0, bytes.length, from)).toString("utf8");
  if (from > offset) {
    const rest = text.slice(text.indexOf("\n") + 1);
    if (rest.trim() !== "") text = rest;
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines.length === 0 ? "(nothing)" : lines.slice(-15).join("\n");
}

/**
 * Keeps the run before this one as server.log.1 rather than appending every run to one file. A
 * recorded server that is still alive may still write the log, so it is appended to then, as is a
 * log that cannot be moved (Windows refuses while some program holds it open without sharing).
 */
function keepPreviousLog(): void {
  if (recordedPid() !== null) return;
  try {
    renameSync(LOG_FILE, `${LOG_FILE}.1`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    const message = `appending to ${LOG_FILE}: it could not be moved to ${LOG_FILE}.1 (${(error as Error).message})`;
    process.stdout.write(`${message}\n`);
    // the Windows launcher's console is hidden: the log is where this can be read
    appendFileSync(LOG_FILE, `start: ${message}\n`);
  }
}

async function settlePort(): Promise<"ready" | "running" | "failed"> {
  if (await canServe(host, port, ipv6Loopback)) return "ready";
  // a start still coming up holds the port: wait for it rather than open a second server beside it
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (recordedPid() !== null && Date.now() < deadline) {
    // that start may have moved to another port itself: follow its choice, or two servers end up side by side
    const kept = portSet ? port : savedPort(PORT_FILE) ?? DEFAULT_PORT;
    if (kept !== port) movePort(kept);
    if (await health()) return "running";
    if (!machineProfile) {
      const bridge = await bridgeHealth();
      if (bridge !== null) {
        const conflict = socketConflict(bridge.runtime);
        if (conflict !== null) {
          failStart(conflict);
          return "failed";
        }
      }
    }
    await Bun.sleep(250);
  }
  // the app holds the port but cannot reach herdr: another port would put a second server beside it (#428). A machine
  // profile answers its TCP port with liveness only, so for one the app found there is another server
  if (!machineProfile) {
    const bridge = await bridgeHealth();
    if (bridge !== null) {
      if (await health()) return "running";
      const conflict = socketConflict(bridge.runtime);
      if (conflict !== null) {
        failStart(conflict);
        return "failed";
      }
      const why = await healthError();
      if (why === null) return "running";
      const pid = recordedPid();
      failStart(`Ovis is running at ${origin}${pid === null ? "" : ` (pid ${pid})`} but cannot reach herdr: ${why}. It keeps this port and answers again once herdr is back.`);
      return "failed";
    }
  }
  const settings = CONFIG_FILES.at(-1) ?? join(CONFIG_DIR, "env");
  const blocked = platform() === "win32"
    ? `port ${port} on ${host} cannot be opened: another program has it, or Windows reserves it for Hyper-V, WSL2 or Docker (netsh interface ipv4 show excludedportrange protocol=tcp lists the reserved ranges).`
    : `port ${port} on ${host} cannot be opened: another program has it.`;
  if (portSet) {
    failStart(`${blocked} Set another PORT in ${settings}`);
    return "failed";
  }
  const free = await freePort(port, DEFAULT_PORT, (candidate) => canServe(host, candidate, ipv6Loopback));
  if (free === null) {
    failStart(`${blocked} Neither can ${[DEFAULT_PORT, ...FALLBACK_PORTS].filter((candidate) => candidate !== port).join(", ")}. Put PORT=<a free port> in ${settings}`);
    return "failed";
  }
  process.stdout.write(`${blocked} Using port ${free} instead; to choose one yourself, put PORT=<port> in ${settings}\n`);
  movePort(free);
  return "ready";
}

export async function start(): Promise<number> {
  warnShadowed();
  const running = await appHealth();
  if (running !== null) return reportAlreadyRunning(running);
  if (machineProfile) {
    process.stderr.write("This plugin does not start a machine profile. Start it with OVIS_PROFILE=machine, OVIS_PREVIEW=fleet and OVIS_STATE_DIR naming a folder of its own, running ovis-server serve.\n");
    return 1;
  }
  mkdirSync(REQUESTED_STATE_DIR, { recursive: true });
  const turn = await takeTurn();
  if (typeof turn === "string") return failStart(`could not start Ovis: ${turn}`);
  try {
    settleStateDir();
    return await startInTurn();
  } finally {
    turn.release();
  }
}

async function startInTurn(): Promise<number> {
  followSavedPort();
  const already = await appHealth();
  if (already !== null) return reportAlreadyRunning(already);
  const settled = await settlePort();
  if (settled === "failed") return 1;
  if (settled === "running") return reportAlreadyRunning(await appHealth());
  // a server an earlier start left running (it did not answer in time: herdr was away, say) may
  // have let go of its port for a moment; another server would stop at its supervisor's lock and
  // take over its record, and `stop` would then miss the one that runs
  const running = provedServer();
  if (running !== null) return failStart(`Ovis (pid ${running}) is still running but does not answer ${origin}/api/health. Stop it before starting it again.`);
  if (!portSet) {
    if (port === DEFAULT_PORT) rmSync(PORT_FILE, { force: true });
    else {
      mkdirSync(APP_STATE_DIR, { recursive: true, mode: 0o700 });
      writeFileSync(`${PORT_FILE}.tmp`, `${port}\n`, { mode: 0o600 });
      renameSync(`${PORT_FILE}.tmp`, PORT_FILE);
    }
  }
  keepPreviousLog();
  const log = openSync(LOG_FILE, "a+");
  const logged = fstatSync(log).size;
  const managed = entryCommand("managed", ROOT);
  // a compiled server keeps its launcher beside itself, a checkout in its own bin/ (scripts/pty-sidecar.ts install)
  const launcher = ovisLauncherBin(env, launcherPaths(COMPILED ? SERVER_ROOT : ROOT));
  // the Rust launcher (crates/ovis-launcher) first: one that stops before Ovis answers hands over to the TypeScript one
  const forms = launcher === null ? [managed] : [[launcher, ...entryCommand("launch-plan", ROOT)], managed];
  for (const [index, [program, ...args]] of forms.entries()) {
    const outcome = await startForm(program!, args, log, logged, index < forms.length - 1);
    if (outcome !== "fall back") return outcome;
    const message = `the Rust launcher ${launcher} stopped before Ovis answered; starting the TypeScript launcher instead`;
    process.stdout.write(`${message}\n`);
    appendFileSync(log, `start: ${message}\n`);
  }
  return 1;
}

/** One form of the server's launcher, started, recorded and waited for: "fall back" when it stopped before it answered and another form follows. */
async function startForm(program: string, args: string[], log: number, logged: number, fallback: boolean): Promise<number | "fall back"> {
  const child = spawn(program, args, {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: {
      ...env,
      [PATH_KEY]: toolPath(),
      HOST: host,
      PORT: String(port),
      // herdr hands the plugin HERDR_SOCKET_PATH; the server (and the attach it
      // spawns) reads HERDR_SOCKET.
      ...((env["HERDR_SOCKET_PATH"] ?? "") !== "" && !configuredSocket ? { HERDR_SOCKET: env["HERDR_SOCKET_PATH"] } : {}),
    },
  });
  child.unref();
  // a program that cannot be started reports it here as well as by having no pid: the pid is what is read
  child.once("error", () => {});
  if (child.pid === undefined) {
    if (fallback) return "fall back";
    process.stderr.write("could not spawn the server\n");
    return 1;
  }
  try {
    const birth = readProcessBirth(child.pid);
    const boundSocket = expectedHerdrSocket();
    writeRecord(OWNER_FILE, `${JSON.stringify({
      pid: child.pid,
      ...(birth.state === "identified" ? { birth: birth.birth } : { birth_unknown: true }),
      ...(boundSocket !== null ? { herdr_socket: boundSocket } : {}),
      port,
    })}\n`);
    writeRecord(PID_FILE, `${child.pid}\n`);
  } catch (error) {
    // a server nothing records would run on unmanaged: `stop` could not find it
    const stopped = await stopSpawned(child);
    forgetServer(child.pid);
    return failStart(`could not record the server it started (pid ${child.pid}): ${(error as Error).message}; ${stopped ? "it was stopped" : "it may still be running"}`, "", log);
  }

  const deadline = Date.now() + READY_TIMEOUT_MS;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  while (Date.now() < deadline && !ended()) {
    if (await health()) {
      process.stdout.write(`Ovis listening at ${origin}\n`);
      if ((env["OVIS_TOKEN"] ?? "") === "") {
        process.stdout.write(`no token set: your own Tailscale devices get in as you; pair any other device in Settings → Devices, or put OVIS_TOKEN=<token> in ${join(CONFIG_DIR, "env")}\n`);
      }
      return 0;
    }
    await Bun.sleep(250);
  }
  if (fallback && ended()) {
    forgetServer(child.pid);
    return "fall back";
  }
  const why = !ended()
    ? `server did not answer ${origin}/api/health within ${READY_TIMEOUT_MS / 1000}s`
    : `the server stopped (exit ${child.exitCode ?? child.signalCode}) before it answered ${origin}/api/health`;
  return failStart(why, `; ${LOG_FILE} ends with:\n${logSince(log, logged)}`, log);
}

/**
 * `launcher-handover <pid>`: run by a release's supervisor (apps/host/supervisor.ts) that the TypeScript launcher of a
 * plugin checkout from before the Rust launcher started. That checkout's own `start` and `stop` stay its version's until
 * herdr moves the checkout, so every start of an install updated in Settings comes through its managed.ts. This starts
 * the release's Rust launcher in its place and, once Ovis answers, records it where the start recorded `pid` (that
 * managed.ts), by the pid and birth the old `stop` identifies a server by; the old chain then exits. Exit 0 once the
 * launcher runs and is recorded; any other exit leaves nothing of it running, and the supervisor runs Ovis as before.
 */
export async function launcherHandover(args: readonly string[]): Promise<number> {
  const former = Number(args[0]);
  if (args.length !== 1 || !Number.isInteger(former) || former <= 0) {
    process.stderr.write("usage: plugin.ts launcher-handover <pid of the launcher it replaces>\n");
    return 2;
  }
  // this release's own launcher: the checkout's (plugin start's launcherPaths) is that version's, which had none
  const launcher = ovisLauncherBin(env, launcherPaths(SERVER_ROOT));
  if (launcher === null) return 1;
  // a Windows stop before 0.5.4 knows the server only as Bun running managed.ts, not by the birth recorded here
  const checkout = env["OVIS_SOURCE_ROOT"] ?? ROOT;
  if (process.platform === "win32") {
    let version = "";
    try { version = String((JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")) as { version?: unknown }).version); } catch {}
    if ((compareVersions(version, "0.5.4") ?? -1) < 0) return 1;
  }
  // a stop of the old launcher before the new one is recorded ends this process with it: the new one goes too, since
  // that stop cannot find it. Listened for before the spawn: a signal with no listener would end this process at once
  let child: ReturnType<typeof spawn> | undefined;
  let recorded = false;
  let abandoned = false;
  const abandon = () => {
    if (recorded || abandoned) return;
    abandoned = true;
    void (child ? stopSpawned(child) : Promise.resolve()).finally(() => process.exit(1));
  };
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.once(signal, abandon);
  // OVIS_LAUNCHER_RELEASE: the launcher runs this release only (apps/host/launch-plan.ts), and its updates keep it
  child = spawn(launcher, entryCommand("launch-plan", SERVER_ROOT), {
    cwd: checkout, detached: true, windowsHide: true, stdio: ["ignore", "inherit", "inherit"], env: { ...env, OVIS_LAUNCHER_RELEASE: SERVER_ROOT },
  });
  child.unref();
  child.once("error", () => {});
  if (child.pid === undefined || abandoned) return 1;
  const launcherPid = child.pid;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let answered = false;
  while (!answered && Date.now() < deadline && !ended()) {
    answered = await health();
    if (!answered) await Bun.sleep(250);
  }
  const giveUp = async (why: string): Promise<number> => {
    await stopSpawned(child);
    process.stderr.write(`The Rust launcher ${launcher} did not take over (${why}); the TypeScript launcher keeps running Ovis.\n`);
    return 1;
  };
  if (!answered || ended()) return await giveUp(ended() ? `it stopped (exit ${child.exitCode ?? child.signalCode})` : `Ovis did not answer ${origin}/api/health within ${READY_TIMEOUT_MS / 1000}s`);
  // the start that ran the old launcher holds the turn until Ovis answers, and records that launcher before then (on
  // Windows only after a slow query for its birth): its record is read, and the new one written, once the turn is had
  const turn = await takeTurn();
  if (typeof turn === "string") return await giveUp(turn);
  let owner: string | null = null;
  try {
    settleStateDir();
    // a launcher nothing records could not be stopped: it only ever takes a recorded server's place
    if (recordedPid() !== former || recordedServer(former) !== "ours") return await giveUp(`pid ${former} is not the Ovis server ${PID_FILE} records`);
    // a signal's cleanup is stopping it already: never record what it stops
    if (abandoned) return 1;
    const birth = readProcessBirth(launcherPid);
    if (ended() || birth.state === "absent") return await giveUp(`it stopped (exit ${child.exitCode ?? child.signalCode}) while this waited for its turn`);
    // the old stop signals only a server whose recorded birth it can match
    if (birth.state !== "identified") return await giveUp("its start time could not be read");
    owner = readFileSync(OWNER_FILE, "utf8");
    let previousSocket: string | undefined;
    let previousPort: number | undefined;
    try {
      const parsed = JSON.parse(owner) as { herdr_socket?: unknown; port?: unknown };
      if (typeof parsed.herdr_socket === "string" && parsed.herdr_socket !== "") previousSocket = parsed.herdr_socket;
      if (typeof parsed.port === "number" && Number.isInteger(parsed.port)) previousPort = parsed.port;
    } catch {}
    const handoverSocket = previousSocket ?? expectedHerdrSocket();
    writeRecord(OWNER_FILE, `${JSON.stringify({
      pid: launcherPid,
      birth: birth.birth,
      ...(handoverSocket !== null ? { herdr_socket: handoverSocket } : {}),
      port: previousPort ?? port,
    })}\n`);
    writeRecord(PID_FILE, `${launcherPid}\n`);
    recorded = true;
  } catch (error) {
    // the pid file still names the old launcher: its owner record must name it again, or its stop refuses
    if (owner !== null) try { writeRecord(OWNER_FILE, owner); } catch {}
    return await giveUp(`it could not be recorded: ${(error as Error).message}`);
  } finally {
    turn.release();
  }
  process.stdout.write(`The Rust launcher (pid ${launcherPid}) runs Ovis in place of the TypeScript launcher (pid ${former}).\n`);
  return 0;
}
