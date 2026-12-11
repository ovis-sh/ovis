import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { coreFolder, IsolatedCore, isolatedHcEnv, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { openLog, startCore } from "./children.ts";
import { CORE_OWNER_FILE, ownsCore } from "./coreOwner.ts";

/**
 * The app's record of its own core, written by its real start (children.ts startCore) against a real hc, in a core
 * folder of the test's own whose core listens where the app's does (session `ovis`). Runs where OVIS_TEST_HC_BIN names an hc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];

const WAIT_MS = 10_000;
const TEST_MS = 60_000;

/** a core folder with the app's data folder in its home: the app's copy of hc, and where its record goes */
function place() {
  const { root } = coreFolder();
  const env = isolatedHcEnv(root, { HC_SESSION: "ovis", HC_SOCKET: join(root, "run", "herdr-core", "ovis.sock") });
  mkdirSync(dirname(env.HC_SOCKET), { recursive: true, mode: 0o700 });
  const userData = join(root, "home", ".config", "Ovis");
  const copy = join(userData, "bin", "herdr-core");
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(bin!, copy);
  chmodSync(copy, 0o755);
  const owner = join(userData, CORE_OWNER_FILE);
  return { root, env, copy, owner, expected: { program: copy, session: "ovis", socket: env.HC_SOCKET } };
}

async function appStart(at: ReturnType<typeof place>): Promise<void> {
  const log = openLog(join(at.root, "ovis.log"));
  try {
    await startCore(at.copy, at.env, log, { owner: at.owner });
  } finally {
    await new Promise<void>((resolve) => log.end(resolve));
  }
}

/** resolves once `path` is gone, from its folder's change events; rejects after WAIT_MS */
async function gone(path: string): Promise<void> {
  const signal = AbortSignal.timeout(WAIT_MS);
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      watcher = watch(dirname(path), { signal }, () => { if (!existsSync(path)) resolve(); });
      signal.addEventListener("abort", () => reject(new Error(`${path} still there after ${WAIT_MS} ms`)));
      // watching first: a removal right before the watch began is seen here
      if (!existsSync(path)) resolve();
    });
  } finally {
    watcher?.close();
  }
}

describe.skipIf(!bin || process.platform !== "linux")("the app's record of its own core, against a real hc", () => {
  /** stopped in this order, one after another: a replacement goes before the core it replaced */
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    const reports = [];
    for (const core of cores.splice(0)) reports.push(await core.stop());
    expect(reports.filter((report) => !stoppedCleanly(report))).toEqual([]);
  });

  it("records the core its own start created, as the instance listening on the session's socket", async () => {
    const at = place();
    await appStart(at);
    const core = new IsolatedCore(at.copy, at);
    cores.push(core);
    await core.adopt();

    const owned = await ownsCore(at.owner, at.expected);

    expect({ pid: owned?.pid, session: owned?.session, socket: owned?.socket }).toEqual({ pid: core.pids[0], session: "ovis", socket: at.env.HC_SOCKET });
  }, TEST_MS);

  it("records nothing for a core that already answered, even one started from the app's own copy", async () => {
    const at = place();
    // what the herdr-core CLI or another client does with that copy before the app starts
    const core = new IsolatedCore(at.copy, at);
    cores.push(core);
    await core.start();

    await appStart(at);

    expect({ recorded: existsSync(at.owner), owned: await ownsCore(at.owner, at.expected) }).toEqual({ recorded: false, owned: null });
  }, TEST_MS);

  it("does not take a core that replaced its own on the socket for the app's", async () => {
    const at = place();
    await appStart(at);
    const first = new IsolatedCore(at.copy, at);
    cores.push(first);
    await first.adopt();
    expect((await first.hc(["server", "stop"])).exit).toBe(0);
    await gone(at.env.HC_SOCKET);
    const next = new IsolatedCore(at.copy, at);
    cores.unshift(next);
    await next.start();

    expect({ recorded: existsSync(at.owner), owned: await ownsCore(at.owner, at.expected) }).toEqual({ recorded: true, owned: null });
  }, TEST_MS);
});
