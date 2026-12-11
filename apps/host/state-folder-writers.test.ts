/**
 * The state folder's check (apps/host/platform/state-folder.ts) in the writers that do not start through serve():
 * createServer as the SSH bridge (remote-entry.ts) and a machine's bridge (machine-entry.ts) call it, the sibling
 * folder it merges from, and the folders a machine's bridge is given under this server's own. Each refuses before it
 * writes anything in a folder that is a link, another account's, or one another Ovis serving herdr-core holds.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "./index.ts";
import { startMachineBridge } from "./herdr-core/machine-bridge.ts";
import { holdFolderForLife } from "./platform/owner-guard.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-state-writers-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** another Ovis serving herdr-core from `dir`: its hold, taken here (a second open of the folder is held apart) */
function heldByCore(dir: string): void {
  const release = holdFolderForLife(dir);
  cleanup.push(release);
}

/** createServer as a bridge calls it; a server it started anyway is stopped, and the refusal returned */
async function bridgeServer(options: Parameters<typeof createServer>[0]): Promise<unknown> {
  try {
    const server = createServer({ port: 0, hostname: "127.0.0.1", tailscaleOwner: null, machines: false, bridgeOnly: true, ...options });
    await server.stop();
    return null;
  } catch (error) { return error; }
}

const posixOnly = process.platform === "win32";

it.skipIf(posixOnly)("createServer refuses a state folder another Ovis serving herdr-core holds, writing nothing there", async () => {
  const state = join(folder(), "state");
  mkdirSync(state, { mode: 0o700 });
  heldByCore(state);
  const refused = await bridgeServer({ stateDir: state });
  expect({ refused: String(refused), entries: readdirSync(state) }).toEqual({ refused: expect.stringContaining("Another Ovis owns this state directory") as unknown as string, entries: [] });
});

it.skipIf(posixOnly)("createServer refuses a state folder another account owns, writing nothing there", async () => {
  const state = join(folder(), "state");
  mkdirSync(state, { mode: 0o700 });
  const uid = process.geteuid!();
  // the folder is this test's: the server is told it runs as another account
  const other = spyOn(process, "geteuid").mockReturnValue(uid + 1);
  cleanup.push(() => other.mockRestore());
  const refused = await bridgeServer({ stateDir: state });
  other.mockRestore();
  expect({ refused: String(refused), entries: readdirSync(state) }).toEqual({ refused: expect.stringContaining("not owned by this user") as unknown as string, entries: [] });
});

it.skipIf(posixOnly)("createServer neither merges from nor writes to a sibling folder another Ovis serving herdr-core holds", async () => {
  const root = folder();
  const [active, sibling] = [join(root, "herdr-web-ui"), join(root, "ovis")];
  for (const dir of [active, sibling]) mkdirSync(dir, { mode: 0o700 });
  const created = "2026-10-25T05:20:00.000Z";
  const devices = JSON.stringify({ gate_closed_at: created, devices: [{ id: "0123456789abcdef", label: "Phone", role: "drive", token_hash: "0".repeat(64), created_at: created, last_seen_at: null }] });
  writeFileSync(join(sibling, "devices.json"), devices, { mode: 0o600 });
  // a retired account file the migration of a folder deletes
  writeFileSync(join(sibling, "account-log.json"), "{}", { mode: 0o600 });
  heldByCore(sibling);
  const refused = await bridgeServer({ stateDir: active, siblingStateDir: sibling, bridgeOnly: false });
  const merged = join(active, "devices.json");
  expect({ refused, merged: existsSync(merged) ? readFileSync(merged, "utf8").includes("0123456789abcdef") : false, sibling: readdirSync(sibling).sort() })
    .toEqual({ refused: null, merged: false, sibling: ["account-log.json", "devices.json"] });
});

it.skipIf(posixOnly)("a machine's bridge makes nothing through a link in the folders it is given under the server's own", async () => {
  const dir = folder();
  const state = join(dir, "state");
  const target = join(dir, "target");
  for (const made of [state, target]) mkdirSync(made, { mode: 0o700 });
  symlinkSync(target, join(state, "hc-machines"));
  const started = startMachineBridge({ id: "m1", name: "m1" }, state);
  await expect(started).rejects.toThrow("the state directory is a link");
  expect(readdirSync(target)).toEqual([]);
}, 60_000);
