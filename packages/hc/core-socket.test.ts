import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { runningCoreSessions } from "./core-socket.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** a socket that answers, as a core's does, at `path` */
async function listen(path: string): Promise<void> {
  const server: Server = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
}

it("lists the sessions whose core answers, in hc's two layouts, and nothing on Windows", async () => {
  // a short folder: a unix socket path has at most 103 bytes on macOS
  const root = mkdtempSync("/tmp/cs-");
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  // beside the state (macOS): one folder per session
  const state = join(root, "state", "herdr-core");
  for (const name of ["work", "gone", "bad name"]) mkdirSync(join(state, name), { recursive: true });
  await listen(join(state, "work", "work.sock"));
  // a socket file a stopped core left: no answer
  writeFileSync(join(state, "gone", "gone.sock"), "");
  expect(await runningCoreSessions({ env: { XDG_STATE_HOME: join(root, "state") }, home: root, platform: "darwin", userRuntimeDir: null })).toEqual(["work"]);
  // in the runtime dir (Linux): `<session>.sock`
  const run = join(root, "run", "herdr-core");
  mkdirSync(run, { recursive: true });
  await listen(join(run, "default.sock"));
  await listen(join(run, "ngo.sock"));
  writeFileSync(join(run, "notes.txt"), "");
  expect(await runningCoreSessions({ env: { XDG_RUNTIME_DIR: join(root, "run") }, home: root, platform: "linux" })).toEqual(["default", "ngo"]);
  expect(await runningCoreSessions({ env: { XDG_RUNTIME_DIR: join(root, "none") }, home: root, platform: "linux" })).toEqual([]);
  expect(await runningCoreSessions({ env: {}, home: root, platform: "win32" })).toEqual([]);
});
