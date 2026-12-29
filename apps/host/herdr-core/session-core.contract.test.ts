/**
 * startSessionBridge on herdr-core's session against a real private core: the child server (machine-entry.ts) runs an
 * adapter of its own on that core and serves its herdr API on loopback; it holds the core's lock while it runs, so a
 * second one is refused with the holder's words (sessionCoreStatus first, the child's own start after); its stop lets
 * go of the lock. Needs a real hc (OVIS_TEST_HC_BIN).
 */
import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { IsolatedCore, isolatedHcEnv, stoppedCleanly } from "../../../scripts/test-hc.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { coreEndpoint, takeCoreLock } from "./core-lock.ts";
import { ChildRefused, sessionCoreStatus, startSessionBridge } from "./machine-bridge.ts";

const bin = process.env["OVIS_TEST_HC_BIN"];
const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

it.skipIf(!bin || process.platform === "win32")("serves herdr-core's session from a child of its own, holds its lock, and lets go of it when stopped", async () => {
  // a short folder: a unix socket path has at most 103 bytes on macOS
  const root = mkdtempSync("/tmp/ovis-sc-");
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  for (const sub of ["home", "state", "config", "run", "ovis"]) mkdirSync(join(root, sub), { mode: 0o700 });
  const env = isolatedHcEnv(root);
  // the child keeps this process's environment: its hc and the core's folders are the private core's
  const saved = Object.fromEntries(["OVIS_HC_BIN", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR"].map((name) => [name, process.env[name]]));
  cleanup.push(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  Object.assign(process.env, { OVIS_HC_BIN: bin, XDG_STATE_HOME: env.XDG_STATE_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR });
  const core = new IsolatedCore(bin!, { root, env });
  cleanup.push(async () => expect(stoppedCleanly(await core.stop())).toBe(true));
  const pc = { id: "s1", name: "second", socket: join(root, "config", "herdr", "sessions", "second", "herdr.sock"), core: { session: env.HC_SESSION, socket: core.socket } };

  expect(await sessionCoreStatus(core.socket)).toBe("gone");
  await core.start();
  expect(await sessionCoreStatus(core.socket)).toBe("usable");

  const bridge = await startSessionBridge(pc, join(root, "ovis"));
  cleanup.push(() => bridge.stop());
  const auth = { authorization: `Bearer ${bridge.endpoint.token}` };
  expect((await fetch(`${bridge.endpoint.url}/api/session`)).status).toBe(401);
  const health = await (await fetch(`${bridge.endpoint.url}/api/health?scope=bridge`, { headers: auth })).json() as { runtime?: string };
  expect(health.runtime).toBe("herdr-core");
  // a workspace made through the child is the core's: hc lists its terminal, in the folder asked for
  const made = await fetch(`${bridge.endpoint.url}/api/workspace/create`, { method: "POST", headers: { ...auth, "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ label: "on-core", cwd: root }) });
  expect(made.status).toBeLessThan(300);
  const { snapshot } = await (await fetch(`${bridge.endpoint.url}/api/session`, { headers: auth })).json() as { snapshot: SessionSnapshot };
  expect(snapshot.workspaces.map((workspace) => workspace.label)).toContain("on-core");
  const { terminals } = JSON.parse((await core.hc(["ls", "--json"])).out) as { terminals: { cwd: string }[] };
  expect(terminals.map((terminal) => terminal.cwd)).toContain(root);

  // the child holds the core: checked first, and a second child refused by the lock itself, with the holder's words
  const held = await sessionCoreStatus(core.socket);
  expect(typeof held === "object" && held.refused).toContain("Another Ovis already serves this herdr-core");
  const second = await startSessionBridge({ ...pc, id: "s2" }, join(root, "ovis")).then(() => null, (error: unknown) => error);
  expect(second).toBeInstanceOf(ChildRefused);
  expect((second as Error).message).toContain("Another Ovis already serves this herdr-core");
  expect((second as Error).message).toContain(bridge.endpoint.url);

  await bridge.stop();
  await bridge.exited;
  // let go of: this process can take the core's lock now
  const release = takeCoreLock(coreEndpoint(core.socket));
  expect(release).not.toBeNull();
  release?.();
  expect(await sessionCoreStatus(core.socket)).toBe("usable");
}, 120_000);
