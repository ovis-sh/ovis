import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, createReadStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, isolatedHcEnv, pidAlive, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { APP_SESSION_FILE } from "../../../packages/hc/app-session.ts";
import { CHOICE_FILE, switchToShared } from "./coreSession.ts";

/**
 * The switch from the app's own session to the shared one, against a real hc in a folder of the test's own: it stops
 * the app's own core, and the terminals in it end, only where that core is positively the app's (Linux reads that from
 * /proc); a core of any other session keeps running. Runs where OVIS_TEST_HC_BIN names an hc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const WAIT_MS = 10_000;
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform !== "linux")("the switch to the shared session, against a real hc", () => {
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    const reports = [];
    for (const core of cores.splice(0)) reports.push(await core.stop());
    expect(reports.filter((report) => !stoppedCleanly(report))).toEqual([]);
  }, TEST_MS);

  /** an install on the app's own session in a folder of its own: its data folder and copy of hc, and a core on `session` listening at the app's address */
  async function install({ session = "ovis", record = true }: { session?: string; record?: boolean } = {}) {
    const folder = coreFolder();
    const { root } = folder;
    mkdirSync(join(root, "run", "herdr-core"), { mode: 0o700 });
    const socket = join(root, "run", "herdr-core", "ovis.sock");
    const data = join(root, "data");
    mkdirSync(join(data, "bin"), { recursive: true });
    const hc = join(data, "bin", "herdr-core");
    copyFileSync(bin!, hc);
    chmodSync(hc, 0o755);
    writeFileSync(join(data, CHOICE_FILE), "ovis\n");
    writeFileSync(join(data, APP_SESSION_FILE), record ? `ovis\n${socket}\n` : "ovis\n");
    const core = new IsolatedCore(hc, { root, env: isolatedHcEnv(root, { HC_SESSION: session, HC_SOCKET: socket }) });
    cores.push(core);
    await core.start();
    // the app's environment: no HC_SOCKET (children.ts coreEnv), so the session's own address is the one in the runtime folder
    const { HC_SOCKET: _socket, HC_SESSION: _session, ...appEnv } = core.env;
    return { core, data, hc, appEnv, choice: () => readFileSync(join(data, CHOICE_FILE), "utf8") };
  }

  /** a core of another session in a folder of its own, standing in for the shared session the user's own hc runs */
  async function shared(): Promise<IsolatedCore> {
    const core = new IsolatedCore(bin!);
    cores.push(core);
    await core.start();
    return core;
  }

  /** a terminal of `core` holding the write end of a FIFO: its end comes once the terminal's programs have all ended */
  async function terminalOf(core: IsolatedCore): Promise<{ ended: Promise<void> }> {
    const fifo = join(core.root, "terminal.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const reader = createReadStream(fifo);
    reader.resume();
    const within = (event: string) => new Promise<void>((resolve, reject) => {
      AbortSignal.timeout(WAIT_MS).addEventListener("abort", () => reject(new Error(`no ${event} of the terminal's FIFO within ${WAIT_MS} ms`)));
      reader.once(event, () => resolve());
    });
    const opened = within("open");
    const ended = within("end");
    ended.catch(() => {});
    expect((await core.hc(["run", "--bg", `exec 3>'${fifo}'; exec sleep 300`])).exit).toBe(0);
    await opened;
    return { ended };
  }

  it("stops the app's own core, whose terminals end, leaves the shared session's core running, and moves the install there", async () => {
    const own = await install();
    const { ended } = await terminalOf(own.core);
    const other = await shared();
    const otherPid = other.pids[0]!;

    expect(await switchToShared(own.hc, own.appEnv, own.data)).toEqual({ switched: true });

    await ended;
    expect({ choice: own.choice(), shared: pidAlive(otherPid) }).toEqual({ choice: "default\n", shared: true });
  }, TEST_MS);

  it.each([
    ["the core at the app's address serves another session", { session: "work" }],
    ["the record names no address, as one written before endpoints", { record: false }],
  ] as const)("stops nothing and stays on the app's own session where %s", async (_, at) => {
    const own = await install(at);
    const pid = own.core.pids[0]!;

    const result = await switchToShared(own.hc, own.appEnv, own.data);

    expect({ switched: result.switched, alive: pidAlive(pid), choice: own.choice() }).toEqual({ switched: false, alive: true, choice: "ovis\n" });
  }, TEST_MS);
});
