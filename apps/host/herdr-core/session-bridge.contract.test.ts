/**
 * startSessionBridge against a real herdr: the child server (machine-entry.ts) serves that session's herdr API on
 * loopback with its own token, is refused without it, and ends when asked.
 */
import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { privateTestHerdr } from "../../../scripts/test-herdr.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { startSessionBridge } from "./machine-bridge.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

it.skipIf(process.platform === "win32")("serves another herdr session's API from its own child server, and stops", async () => {
  // a short folder: a unix socket path has at most 103 bytes on macOS
  const root = mkdtempSync("/tmp/ovis-sb-");
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const herdr = await privateTestHerdr(join(root, "h"));
  cleanup.push(() => herdr.stop());
  // this server's own state folder, as it has it: the session's folder is made in it
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const bridge = await startSessionBridge({ id: "s1", name: "second", socket: herdr.socket }, join(root, "state"));
  cleanup.push(() => bridge.stop());
  expect(bridge.endpoint.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect((await fetch(`${bridge.endpoint.url}/api/session`)).status).toBe(401);
  const answer = await fetch(`${bridge.endpoint.url}/api/session`, { headers: { authorization: `Bearer ${bridge.endpoint.token}` } });
  expect(answer.status).toBe(200);
  const { snapshot } = await answer.json() as { snapshot: SessionSnapshot };
  // the private herdr keeps one resident workspace (scripts/test-herdr.ts): that session's, not this process's herdr
  expect(snapshot.workspaces.length).toBeGreaterThan(0);
  const health = await (await fetch(`${bridge.endpoint.url}/api/health`, { headers: { authorization: `Bearer ${bridge.endpoint.token}` } })).json() as { herdr?: { version?: string } };
  expect(typeof health.herdr?.version).toBe("string");
  await bridge.stop();
  await bridge.exited;
  await expect(fetch(`${bridge.endpoint.url}/api/health`)).rejects.toThrow();
}, 60_000);
