import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { coreFolder, IsolatedCore, isolatedHcEnv, pidAlive, stoppedCleanly } from "../../../scripts/test-hc.ts";

/**
 * The .deb's prerm (before-remove.sh) against a real hc, as root runs it for the user who removed the package with
 * pkexec: getent and runuser are stand-ins that name a scratch account whose home is the test's own and run the user's
 * part in place, with the runtime folder of the test's core (the account's /run/user is never reached). The core
 * listens where the app's own does for that account: session `ovis`, no HC_SOCKET. Runs where OVIS_TEST_HC_BIN names an hc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];

const SCRIPT = join(import.meta.dir, "before-remove.sh");
/** an account number with no /run/user folder of its own, so the runtime folder is the one runuser's stand-in gives */
const UID = "4000000";
const WAIT_MS = 10_000;
const TEST_MS = 60_000;

interface Folder {
  root: string;
  env: Record<string, string>;
  /** where the app keeps its copy of hc for this account (`<userData>/bin`) */
  copy: string;
}

/** a core folder of the test's own whose core is the app's session for the scratch account */
function folder(): Folder {
  const { root } = coreFolder();
  const env = isolatedHcEnv(root, { HC_SESSION: "ovis", HC_SOCKET: join(root, "run", "herdr-core", "ovis.sock") });
  mkdirSync(dirname(env.HC_SOCKET), { recursive: true, mode: 0o700 });
  const copy = join(root, "home", ".config", "Ovis", "bin", "herdr-core");
  mkdirSync(dirname(copy), { recursive: true });
  return { root, env, copy };
}

/** a core folder of its own for a core on another session, listening at `socket` under it */
function otherFolder(session: string, socket: (root: string) => string): { root: string; env: Record<string, string> } {
  const { root } = coreFolder();
  const env = isolatedHcEnv(root, { HC_SESSION: session, HC_SOCKET: socket(root) });
  mkdirSync(dirname(env.HC_SOCKET), { recursive: true, mode: 0o700 });
  return { root, env };
}

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** an hc at `path` that writes each command it is asked to `asked`, then runs the real one at `real` */
function loggingHc(path: string, real: string, asked: string): void {
  executable(path, `#!/bin/sh\necho "$*" >> '${asked}'\nexec '${real}' "$@"\n`);
}

const askedOf = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);

/** `before-remove.sh remove` as dpkg runs it, with the scratch account's stand-ins first on PATH and `extra` in root's environment */
async function removePackage({ root }: Folder, extra: Record<string, string> = {}): Promise<{ exit: number; out: string }> {
  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  executable(join(stubs, "getent"), `#!/bin/sh\n[ "$1 $2" = "passwd ${UID}" ] && echo 'ovis-test:x:${UID}:${UID}::${root}/home:/bin/sh'\n`);
  // runuser -u <user> -- env -i <vars> <command>: the command runs here, under the test's runtime folder
  executable(join(stubs, "runuser"), `#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\n[ "$1 $2" = "env -i" ] || exit 97\nshift 2\nexec env -i XDG_RUNTIME_DIR='${root}/run' "$@"\n`);
  const child = Bun.spawn(["bash", SCRIPT, "remove"], { env: { ...extra, PATH: `${stubs}:/usr/bin:/bin`, PKEXEC_UID: UID }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exit, out: out + err };
}

/** resolves on `event` of `emitter`, rejects after WAIT_MS */
function next(emitter: NodeJS.EventEmitter, event: string, what: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const signal = AbortSignal.timeout(WAIT_MS);
    signal.addEventListener("abort", () => reject(new Error(`no ${what} within ${WAIT_MS} ms`)));
    emitter.once(event, () => resolve());
  });
}

/**
 * A terminal of `core` whose program holds the write end of a FIFO: the read end's open resolves once it runs, and its
 * end comes when the terminal's programs have all ended, as nothing else writes there.
 */
async function terminalOf(core: IsolatedCore, root: string): Promise<{ ended: Promise<void> }> {
  const fifo = join(root, "terminal.fifo");
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
  const reader = createReadStream(fifo);
  reader.resume();
  const opened = next(reader, "open", "terminal holding the FIFO");
  const ended = next(reader, "end", "end of the terminal's programs");
  ended.catch(() => {});
  const ran = await core.hc(["run", "--bg", `exec 3>'${fifo}'; exec sleep 300`]);
  expect(ran.exit).toBe(0);
  await opened;
  return { ended };
}

describe.skipIf(!bin || process.platform !== "linux")("removing the .deb, against a real hc", () => {
  const cores: IsolatedCore[] = [];
  const roots: string[] = [];
  const children: Bun.Subprocess[] = [];

  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    const reports = await Promise.all(cores.splice(0).map((core) => core.stop()));
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    expect(reports.filter((report) => !stoppedCleanly(report))).toEqual([]);
  });

  it("stops the core on the app's session, and the terminals in it end", async () => {
    const place = folder();
    copyFileSync(bin!, place.copy);
    chmodSync(place.copy, 0o755);
    const core = new IsolatedCore(place.copy, place);
    cores.push(core);
    await core.start();
    const terminal = await terminalOf(core, place.root);

    const removed = await removePackage(place);

    expect(removed.exit).toBe(0);
    await terminal.ended;
  }, TEST_MS);

  it("leaves cores on other sessions running: a custom one, the default one, and one a configured or inherited socket names", async () => {
    const place = folder();
    roots.push(place.root);
    copyFileSync(bin!, place.copy);
    chmodSync(place.copy, 0o755);
    const others = [
      otherFolder("work", (root) => join(root, "run", "herdr-core", "work.sock")),
      otherFolder("dflt", (root) => join(root, "run", "herdr-core", "default.sock")),
      otherFolder("named", (root) => join(root, "run", "named.sock")),
    ].map((at) => new IsolatedCore(bin!, at));
    cores.push(...others);
    for (const core of others) await core.start();
    const named = others[2]!;
    // hc's own config for the account names that core's socket, and so does an HC_SOCKET in root's environment
    mkdirSync(join(place.root, "home", ".config", "herdr-core"), { recursive: true });
    writeFileSync(join(place.root, "home", ".config", "herdr-core", "config.toml"), `socket = "${named.socket}"\n`);
    const pids = others.map((core) => core.pids[0]!);

    const removed = await removePackage(place, { HC_SOCKET: named.socket });

    const answering = await Promise.all(others.map(async (core) => (JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number }).pid));
    expect({ exit: removed.exit, alive: pids.map(pidAlive), answering }).toEqual({ exit: 0, alive: [true, true, true], answering: pids });
  }, TEST_MS);

  it("asks hc nothing, so starts and stops no core, when the app's session has only a stale socket", async () => {
    const place = folder();
    roots.push(place.root);
    const asked = join(place.root, "asked");
    loggingHc(place.copy, bin!, asked);
    // a listener on the session's socket, killed so that its socket file stays behind
    const listener = Bun.spawn([process.execPath, "-e", `require("net").createServer().listen(process.argv[1], () => console.log("up"))`, place.env.HC_SOCKET], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
    children.push(listener);
    const reader = listener.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("up\n");
    listener.kill("SIGKILL");
    await listener.exited;

    const removed = await removePackage(place);

    const socketLeft = existsSync(place.env.HC_SOCKET);
    const listening = readFileSync("/proc/net/unix", "latin1").split("\n").some((line) => line.endsWith(` ${place.env.HC_SOCKET}`));
    if (listening) {
      const left = new IsolatedCore(bin!, place);
      await left.adopt();
      cores.push(left);
    }
    expect({ exit: removed.exit, asked: askedOf(asked), socketLeft, listening }).toEqual({ exit: 0, asked: [], socketLeft: true, listening: false });
  }, TEST_MS);

  it("asks hc nothing, so starts no core, when nothing is on the app's session", async () => {
    const place = folder();
    roots.push(place.root);
    const asked = join(place.root, "asked");
    loggingHc(place.copy, bin!, asked);

    const removed = await removePackage(place);

    const socketLeft = existsSync(place.env.HC_SOCKET);
    // a core the removal started is stopped here, through the helper that proves each pid before it ends it
    if (socketLeft) {
      const left = new IsolatedCore(bin!, place);
      await left.adopt();
      cores.push(left);
    }
    expect({ exit: removed.exit, asked: askedOf(asked), socketLeft }).toEqual({ exit: 0, asked: [], socketLeft: false });
  }, TEST_MS);
});
