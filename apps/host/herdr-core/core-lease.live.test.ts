import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";

/**
 * One Ovis server per herdr-core: real servers (apps/host/index.ts), each on a state folder of its own, on one real hc
 * of the test's own (IsolatedCore). Runs only where OVIS_TEST_HC_BIN names an hc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 120_000;
/** longer than a lease a killed server leaves behind may last, with room for the starts that ask meanwhile */
const EXPIRY_WAIT_MS = 60_000;

interface Server {
  /** what the server said before it listened or exited */
  said: () => string;
  /** its origin once it says it listens, or null when it exited first */
  listening: Promise<string | null>;
  exited: Promise<number>;
  kill: (signal: NodeJS.Signals) => Promise<number>;
}

describe.skipIf(!bin || process.platform === "win32")("one Ovis server per herdr-core", () => {
  let core: IsolatedCore;
  const started: Server[] = [];

  beforeEach(async () => {
    core = new IsolatedCore(bin!);
    await core.start();
  }, TEST_MS);

  afterEach(async () => {
    // every server this test started, by the handle it recorded, then the core
    for (const server of started.splice(0)) await server.kill("SIGKILL");
    expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** the real server on `folder` (under the core's own root) and the test's core */
  function serve(folder: string): Server {
    const state = join(core.root, folder);
    mkdirSync(state, { recursive: true, mode: 0o700 });
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "index.ts")], {
      env: { ...core.env, HOST: "127.0.0.1", PORT: "0", OVIS_STATE_DIR: state, OVIS_RUNTIME: "herdr-core", OVIS_HC_BIN: bin!, TMPDIR: core.root, HERDR_TEST_MODE: "unit" },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    let text = "";
    const decoder = new TextDecoder();
    const read = async (stream: ReadableStream<Uint8Array>, onText?: () => boolean) => {
      for await (const chunk of stream) {
        text += decoder.decode(chunk, { stream: true });
        if (onText?.()) return;
      }
    };
    void read(child.stderr);
    const origin = () => /^Ovis listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\r?$/m.exec(text)?.[1];
    // stdout read to its end after the listening line too, so the server never blocks on a full pipe
    const listening = (async () => {
      await read(child.stdout, () => origin() !== undefined);
      const found = origin();
      if (found !== undefined) void read(child.stdout);
      return found ?? null;
    })();
    const server: Server = {
      said: () => text,
      listening,
      exited: child.exited,
      kill: async (signal) => {
        if (child.exitCode === null && child.signalCode === null) child.kill(signal);
        return child.exited;
      },
    };
    started.push(server);
    return server;
  }

  /** a server that must listen: its origin */
  async function listens(server: Server): Promise<string> {
    const origin = await server.listening;
    if (origin === null) throw new Error(`the server exited (${await server.exited}) instead of listening:\n${server.said()}`);
    return origin;
  }

  /** a server that must refuse: what it said as it exited 1, never listening */
  async function refuses(server: Server): Promise<string> {
    // one that listens fails here at once, rather than when the test's time runs out waiting for its exit
    expect(await server.listening).toBeNull();
    expect(await server.exited).toBe(1);
    return server.said();
  }

  it("refuses a second server on another state folder, naming the one that serves the core and where to open it", async () => {
    const first = await listens(serve("first"));
    const said = await refuses(serve("second"));
    expect(said).toContain("Another Ovis serves this herdr-core");
    expect(said).toContain(first);
  }, TEST_MS);

  it("lets another server start once the lease of one killed with SIGKILL ran out, and not before", async () => {
    const first = serve("first");
    await listens(first);
    await first.kill("SIGKILL");
    // its lease outlives it until it runs out: a start right after the kill is refused
    expect(await refuses(serve("second"))).toContain("Another Ovis serves this herdr-core");
    // each start is the state asked for: a refusal ends with the server's exit, and the next one asks again
    const deadline = Date.now() + EXPIRY_WAIT_MS;
    for (;;) {
      const second = serve("second");
      if (await second.listening !== null) break;
      expect(await second.exited).toBe(1);
      expect(second.said()).toContain("Another Ovis serves this herdr-core");
      if (Date.now() > deadline) throw new Error(`no second server within ${EXPIRY_WAIT_MS / 1000} s of the first one's kill`);
    }
  }, TEST_MS);

  it("lets the next server start at once after the first one stopped", async () => {
    const first = serve("first");
    await listens(first);
    expect(await first.kill("SIGTERM")).toBe(0);
    await listens(serve("second"));
  }, TEST_MS);

  it("lets a server on the same state folder take the core at once after one killed with SIGKILL", async () => {
    const first = serve("first");
    await listens(first);
    await first.kill("SIGKILL");
    await listens(serve("first"));
  }, TEST_MS);
});
