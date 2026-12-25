import { expect, it } from "bun:test";
import { ScriptedPc } from "./server.ts";
import { handleDevicesApi } from "./server-devices.ts";

const makePcs = () => {
  const own = new ScriptedPc(), mini = new ScriptedPc();
  own.put({ kind: "pc", name: "workstation", runtime: "herdr", version: "0.9", problem: null, workspaces: [], others: [{ id: "mini", name: "macmini", way: "address" }] });
  mini.put({ kind: "pc", name: "macmini", runtime: "herdr-core", version: "1.0", problem: null, workspaces: [] });
  return { own, mini, pcs: new Map<string, ScriptedPc>([["", own], ["mini", mini]]) };
};

const ask = async (pcs: Map<string, ScriptedPc>, path: string, init?: RequestInit) => {
  const url = new URL(`http://127.0.0.1${path}`);
  const res = await handleDevicesApi(new Request(url, init), url.pathname, url.searchParams, pcs);
  expect(res).not.toBeNull();
  return res!;
};

it("enforces real host headers, watch-only refusals, device ID format, and error shapes in server-devices", async () => {
  const { own, mini, pcs } = makePcs();
  own.dev.devices = [{ id: "0123456789abcdef", label: "iPhone", role: "drive", created_at: "2026-01-01T00:00:00Z", last_seen_at: "2026-01-01T00:00:00Z", current: false, via_relay: true, connection: { route: "lan", rtt_ms: 8, since: "2026-01-01T00:00:00Z" } }];

  // Missing mutation headers are refused like the real host
  expect((await ask(pcs, "/api/devices/pair/start", { method: "POST", body: "{}" })).status).toBe(403);
  expect((await ask(pcs, "/api/relay/start", { method: "POST" })).status).toBe(403);
  expect((await ask(pcs, "/api/machines/address", { method: "POST", headers: { "x-herdr-machine": "1" }, body: JSON.stringify({ address: "https://a.example", code: "123456" }) })).status).toBe(403);

  // Invalid device ID format returns 400 invalid_device
  const badId = await ask(pcs, "/api/devices/not-hex", { method: "DELETE", headers: { "x-herdr-machine": "1" } });
  expect(badId.status).toBe(400);
  expect(((await badId.json()) as { error: { code: string } }).error.code).toBe("invalid_device");

  // Watch-only refuses mutations, account status, github status/sign-in, and strips device connections
  own.watch = true;
  const devList = await (await ask(pcs, "/api/devices?check=1")).json() as { devices: { connection?: unknown }[] };
  expect(devList.devices[0]?.connection).toBeUndefined();
  expect(own.dev.deviceChecks).toBe(0);
  expect((await ask(pcs, "/api/account/status")).status).toBe(403);
  expect((await ask(pcs, "/api/devices/pair/start", { method: "POST", headers: { "x-herdr-machine": "1" }, body: "{}" })).status).toBe(403);
  expect((await ask(pcs, "/api/workspace/github/status")).status).toBe(403);
  expect((await ask(pcs, "/api/machines/mini/workspace/github/status")).status).toBe(403);
  own.watch = false;

  // Cross-site GitHub read refused; gh missing returns 409 gh_missing
  expect((await ask(pcs, "/api/workspace/github/status", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  mini.dev.githubStatus = { gh: "missing" };
  const ghMissing = await ask(pcs, "/api/machines/mini/workspace/github/sign-in", { method: "POST", headers: { "x-herdr-machine": "1" }, body: "{}" });
  expect(ghMissing.status).toBe(409);
  expect(((await ghMissing.json()) as { error: { code: string } }).error.code).toBe("gh_missing");

  // Relay caller cannot sign out via /api/auth, cannot add PC by address, and non-ownWindow cannot read /api/audit
  own.dev.authVia = "relay";
  own.dev.ownWindow = false;
  expect(((await (await ask(pcs, "/api/auth", { method: "DELETE" })).json()) as { error: { code: string } }).error.code).toBe("device_key_required");
  expect((await ask(pcs, "/api/machines/address", { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1" }, body: JSON.stringify({ address: "https://a.example", code: "123456" }) })).status).toBe(403);
  expect((await ask(pcs, "/api/audit")).status).toBe(403);
});
