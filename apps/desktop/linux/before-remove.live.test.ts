import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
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

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** an hc at `path` that writes each command it is asked to `asked`, then runs the real one at `real` */
function loggingHc(path: string, real: string, asked: string): void {
  executable(path, `#!/bin/sh\necho "$*" >> '${asked}'\nexec '${real}' "$@"\n`);
}

const askedOf = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);

/** `before-remove.sh remove` as dpkg runs it, with the scratch account's stand-ins first on PATH */
async function removePackage({ root }: Folder): Promise<{ exit: number; out: string }> {
  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  executable(join(stubs, "getent"), `#!/bin/sh\n[ "$1 $2" = "passwd ${UID}" ] && echo 'ovis-test:x:${UID}:${UID}::${root}/home:/bin/sh'\n`);
  // runuser -u <user> -- env -i <vars> <command>: the command runs here, under the test's runtime folder
  executable(join(stubs, "runuser"), `#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\n[ "$1 $2" = "env -i" ] || exit 97\nshift 2\nexec env -i XDG_RUNTIME_DIR='${root}/run' "$@"\n`);
  const child = Bun.spawn(["bash", SCRIPT, "remove"], { env: { PATH: `${stubs}:/usr/bin:/bin`, PKEXEC_UID: UID }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exit, out: out + err };
}

/** resolves once `path` is gone, from the folder's change events; rejects after WAIT_MS */
async function gone(path: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const signal = AbortSignal.timeout(WAIT_MS);
  const watcher = watch(dirname(path), { signal }, () => { if (!existsSync(path)) resolve(); });
  signal.addEventListener("abort", () => reject(new Error(`${path} still there after ${WAIT_MS} ms`)));
  // watching first: a removal right before the watch began is seen here
  if (!existsSync(path)) resolve();
  try {
    await promise;
  } finally {
    watcher.close();
  }
}

describe.skipIf(!bin || process.platform !== "linux")("removing the .deb, against a real hc", () => {
  const cores: IsolatedCore[] = [];
  const roots: string[] = [];

  afterEach(async () => {
    const reports = await Promise.all(cores.splice(0).map((core) => core.stop()));
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    expect(reports.filter((report) => !stoppedCleanly(report))).toEqual([]);
  });

  it("leaves a core on the app's session that runs from another hc running, and names that hc", async () => {
    const place = folder();
    const other = join(place.root, "other", "herdr-core");
    mkdirSync(dirname(other));
    copyFileSync(bin!, other);
    const core = new IsolatedCore(other, place);
    cores.push(core);
    await core.start();
    const pid = core.pids[0]!;
    const asked = join(place.root, "asked");
    loggingHc(place.copy, other, asked);

    const removed = await removePackage(place);

    const status = await core.hc(["server", "status", "--json"]);
    expect({
      exit: removed.exit,
      namesOther: removed.out.includes(other),
      stopAsked: askedOf(asked).filter((command) => command.startsWith("server stop")),
      alive: pidAlive(pid),
      // a stopped core would leave status to start a new one, with another pid
      answeringPid: (JSON.parse(status.out) as { pid: number }).pid,
    }).toEqual({ exit: 0, namesOther: true, stopAsked: [], alive: true, answeringPid: pid });
  }, TEST_MS);

  it("stops the core on the app's session that runs from the app's own copy", async () => {
    const place = folder();
    copyFileSync(bin!, place.copy);
    chmodSync(place.copy, 0o755);
    const core = new IsolatedCore(place.copy, place);
    cores.push(core);
    await core.start();

    const removed = await removePackage(place);

    expect(removed.exit).toBe(0);
    await gone(place.env.HC_SOCKET);
  }, TEST_MS);

  it("starts no core when none runs on the app's session", async () => {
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
