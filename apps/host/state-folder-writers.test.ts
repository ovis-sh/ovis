/**
 * The state folder's check (apps/host/platform/state-folder.ts) in the writers that do not start through serve():
 * createServer as the SSH bridge (remote-entry.ts) and a machine's bridge (machine-entry.ts) call it, the sibling
 * folder it merges from, and the folders a machine's bridge is given under this server's own. Each refuses before it
 * writes anything in a folder that is a link, another account's, or one another Ovis serving herdr-core holds.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "./index.ts";
import { startMachineBridge } from "./herdr-core/machine-bridge.ts";
import { holdFolderForLife } from "./platform/owner-guard.ts";
import { loadRelayIdentity } from "./relay/identity.ts";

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
async function bridgeServer(stateDir: string, options: Parameters<typeof createServer>[0] = {}): Promise<unknown> {
  try {
    const server = createServer({ port: 0, stateDir, hostname: "127.0.0.1", tailscaleOwner: null, machines: false, bridgeOnly: true, ...options });
    await server.stop();
    return null;
  } catch (error) { return error; }
}

const posixOnly = process.platform === "win32";

it.skipIf(posixOnly)("createServer refuses a state folder another Ovis serving herdr-core holds, writing nothing there", async () => {
  const state = join(folder(), "state");
  mkdirSync(state, { mode: 0o700 });
  heldByCore(state);
  const refused = await bridgeServer(state);
  expect({ refused: String(refused), entries: readdirSync(state) }).toEqual({ refused: expect.stringContaining("Another Ovis owns this state directory") as unknown as string, entries: [] });
});

it.skipIf(posixOnly)("createServer refuses a state folder another account owns, writing nothing there", async () => {
  const state = join(folder(), "state");
  mkdirSync(state, { mode: 0o700 });
  const uid = process.geteuid!();
  // the folder is this test's: the server is told it runs as another account
  const other = spyOn(process, "geteuid").mockReturnValue(uid + 1);
  cleanup.push(() => other.mockRestore());
  const refused = await bridgeServer(state);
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
  const refused = await bridgeServer(active, { siblingStateDir: sibling, bridgeOnly: false });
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

it.skipIf(posixOnly)("keeps paired devices out, and says why, while the install's other folder that may hold their removal is held by another Ovis", async () => {
  const root = folder();
  const [active, sibling] = [join(root, "herdr-web-ui"), join(root, "ovis")];
  for (const dir of [active, sibling]) mkdirSync(dir, { mode: 0o700 });
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const row = { id: "1".repeat(16), role: "drive", label: "Phone", token_hash: "c".repeat(64), relay_public_key: key, created_at: past, last_seen_at: null };
  writeFileSync(join(active, "devices.json"), JSON.stringify({ gate_closed_at: past, devices: [row] }), { mode: 0o600 });
  // the other folder removed that phone on this PC: a removal only it holds
  writeFileSync(join(sibling, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key, account: "", removed_at: past, record_id: "local" }] }), { mode: 0o600 });
  heldByCore(sibling);
  const server = createServer({ port: 0, stateDir: active, siblingStateDir: sibling, hostname: "127.0.0.1", tailscaleOwner: null, machines: false, accountOpensAll: true });
  cleanup.push(() => server.stop());
  const devices = server.context.services.devices;
  expect({ row: devices.sessionRow(row.id), why: devices.accountError ?? "" }).toEqual({ row: null, why: expect.stringContaining("other state folder") as unknown as string });
});

it.skipIf(posixOnly)("a machine's bridge makes nothing in its folder while another Ovis serving herdr-core holds that folder", async () => {
  const state = join(folder(), "state");
  const own = join(state, "hc-machines", "m1");
  mkdirSync(own, { recursive: true, mode: 0o700 });
  heldByCore(own);
  await expect(startMachineBridge({ id: "m1", name: "m1" }, state)).rejects.toThrow("Another Ovis owns this state directory");
  expect(readdirSync(own)).toEqual([]);
}, 60_000);

it.skipIf(posixOnly)("an SSH bridge writes nothing through a bridges folder that is a link, and says why", async () => {
  const root = folder();
  const home = join(root, "home");
  const target = join(root, "target");
  // the bridges folder a bridge writes its lock, log and results in: ~/.ovis/bridges
  mkdirSync(join(home, ".ovis"), { recursive: true, mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, join(home, ".ovis", "bridges"));
  const bridge = Bun.spawn([process.execPath, join(import.meta.dir, "remote-entry.ts")], {
    env: { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), HERDR_REMOTE_SESSION: "t1", OVIS_HERDR_BIN: join(root, "no-herdr") },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
  });
  cleanup.push(async () => { bridge.kill(); await bridge.exited; });
  const [code, stderr] = await Promise.all([bridge.exited, new Response(bridge.stderr).text()]);
  expect({ failed: code !== 0, written: readdirSync(target) }).toEqual({ failed: true, written: [] });
  expect(stderr).toContain("is a link");
}, 90_000);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("createServer repairs an owner's state folder it may not read, as the server's start does, and serves from it", async () => {
  const state = join(folder(), "state");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o300);
  cleanup.push(() => chmodSync(state, 0o700));
  const refused = await bridgeServer(state);
  expect({ refused, mode: statSync(state).mode & 0o777 }).toEqual({ refused: null, mode: 0o700 });
});

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("serves paired devices beside an unheld sibling of the owner's it may not read, which it repairs as its own folder", async () => {
  const root = folder();
  const [active, sibling] = [join(root, "herdr-web-ui"), join(root, "ovis")];
  for (const dir of [active, sibling]) mkdirSync(dir, { mode: 0o700 });
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const row = { id: "2".repeat(16), role: "drive", label: "Phone", token_hash: "d".repeat(64), relay_public_key: key, created_at: past, last_seen_at: null };
  writeFileSync(join(active, "devices.json"), JSON.stringify({ gate_closed_at: past, devices: [row] }), { mode: 0o600 });
  chmodSync(sibling, 0o300);
  cleanup.push(() => chmodSync(sibling, 0o700));
  const server = createServer({ port: 0, stateDir: active, siblingStateDir: sibling, hostname: "127.0.0.1", tailscaleOwner: null, machines: false, accountOpensAll: true });
  cleanup.push(() => server.stop());
  const devices = server.context.services.devices;
  expect({ served: devices.sessionRow(row.id) !== null, why: devices.accountError, mode: statSync(sibling).mode & 0o777 }).toEqual({ served: true, why: null, mode: 0o700 });
});

it.skipIf(posixOnly)("registers no bridge in the bridges folder of a state folder another Ovis serving herdr-core holds, and serves on", async () => {
  const root = folder();
  const legacy = join(root, "home", ".config", "herdr-web-ui");
  const own = join(root, "own");
  for (const dir of [legacy, own]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  heldByCore(legacy);
  // a process of its own, so the home it reads (os.homedir, read once) is the test's
  const script = `const { createServer } = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});
const server = createServer({ port: 0, stateDir: process.argv[1], hostname: "127.0.0.1", tailscaleOwner: null, machines: false, registerBridge: true });
console.log(server.port > 0 ? "listening" : "not listening");
await server.stop();
process.exit(0);`;
  const run = Bun.spawn([process.execPath, "-e", script, own], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "home", ".config") }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  cleanup.push(async () => { run.kill(); await run.exited; });
  const [out] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  expect({ out: out.trim().split("\n").at(-1), written: readdirSync(legacy) }).toEqual({ out: "listening", written: [] });
}, 90_000);

/**
 * registerBridge as a bridge calls it, in a process of its own with the test's home, then closed: what the folder older
 * releases used looked like while it was registered and after. `old` is that folder, made or not, held or not, first.
 */
async function oldFolderAround(old: "absent" | "free" | "held"): Promise<{ registered: boolean; exists: boolean; during: string[]; takenDuring: boolean; after: string[] }> {
  const home = join(folder(), "home");
  const legacy = join(home, ".config", "herdr-web-ui");
  mkdirSync(join(home, ".config"), { recursive: true, mode: 0o700 });
  if (old !== "absent") mkdirSync(legacy, { mode: 0o700 });
  if (old === "held") heldByCore(legacy);
  const script = `const { existsSync, readdirSync } = await import("node:fs");
const { registerBridge } = await import(${JSON.stringify(join(import.meta.dir, "services", "machines", "bridge.ts"))});
const owner = await import(${JSON.stringify(join(import.meta.dir, "platform", "owner-guard.ts"))});
const legacy = ${JSON.stringify(legacy)};
const list = () => existsSync(legacy) ? readdirSync(legacy, { recursive: true }).sort() : [];
const registration = registerBridge(1, "a".repeat(64));
const during = list();
// another Ovis serving herdr-core takes the folder while this bridge is registered: nothing of this one keeps it out
let takenDuring = false;
if (${JSON.stringify(old)} === "free") { try { owner.holdFolderForLife(legacy)(); takenDuring = true; } catch {} }
registration.close();
console.log(JSON.stringify({ registered: registration.registered, exists: existsSync(legacy), during, takenDuring, after: list() }));
process.exit(0);`;
  const run = Bun.spawn([process.execPath, "-e", script], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: join(home, "xdg") }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  cleanup.push(async () => { run.kill(); await run.exited; });
  const [out] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  return JSON.parse(out.trim().split("\n").at(-1) ?? "null") as { registered: boolean; exists: boolean; during: string[]; takenDuring: boolean; after: string[] };
}

it.skipIf(posixOnly)("registers in ~/.ovis/bridges alone, creating, writing and locking nothing in the folder older releases used", async () => {
  expect(await oldFolderAround("absent")).toEqual({ registered: true, exists: false, during: [], takenDuring: false, after: [] });
  expect(await oldFolderAround("free")).toEqual({ registered: true, exists: true, during: [], takenDuring: true, after: [] });
  expect(await oldFolderAround("held")).toEqual({ registered: true, exists: true, during: [], takenDuring: false, after: [] });
}, 90_000);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("starts and registers in ~/.ovis/bridges when the legacy state folder cannot be looked at", async () => {
  const root = folder();
  const home = join(root, "home"), own = join(root, "own");
  for (const dir of [join(home, ".config", "herdr-web-ui"), own]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // ~/.config may not be searched: the legacy folder's lstat is refused (EACCES)
  chmodSync(join(home, ".config"), 0o000);
  cleanup.push(() => chmodSync(join(home, ".config"), 0o700));
  const script = `const { createServer } = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});
const server = createServer({ port: 0, stateDir: process.argv[1], hostname: "127.0.0.1", tailscaleOwner: null, machines: false, registerBridge: true });
console.log(server.port > 0 ? "listening" : "not listening");
process.exit(0);`;
  const run = Bun.spawn([process.execPath, "-e", script, own], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: join(root, "xdg") }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  cleanup.push(async () => { run.kill(); await run.exited; });
  const [out] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  expect({ out: out.trim().split("\n").at(-1), own: readdirSync(join(home, ".ovis", "bridges")).filter((name) => name.endsWith(".json")).length }).toEqual({ out: "listening", own: 1 });
}, 90_000);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("changes no mode of a sibling another install's identity names, and takes nothing from it", async () => {
  const root = folder();
  const [active, sibling] = [join(root, "herdr-web-ui"), join(root, "ovis")];
  for (const dir of [active, sibling]) mkdirSync(dir, { mode: 0o700 });
  // two PCs' identities: the sibling is another install's folder
  expect(loadRelayIdentity(active).server_id).not.toBe(loadRelayIdentity(sibling).server_id);
  chmodSync(sibling, 0o300);
  cleanup.push(() => chmodSync(sibling, 0o700));
  const refused = await bridgeServer(active, { siblingStateDir: sibling, bridgeOnly: false });
  expect({ refused, mode: statSync(sibling).mode & 0o777 }).toEqual({ refused: null, mode: 0o300 });
});

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("neither repairs nor merges a sibling whose identity it may not read, and says what to do", async () => {
  const root = folder();
  const [active, sibling] = [join(root, "herdr-web-ui"), join(root, "ovis")];
  for (const dir of [active, sibling]) mkdirSync(dir, { mode: 0o700 });
  loadRelayIdentity(active);
  loadRelayIdentity(sibling);
  writeFileSync(join(sibling, "account-log.json"), "{}", { mode: 0o600 });
  chmodSync(sibling, 0o200);
  cleanup.push(() => chmodSync(sibling, 0o700));
  const server = createServer({ port: 0, stateDir: active, siblingStateDir: sibling, hostname: "127.0.0.1", tailscaleOwner: null, machines: false, accountOpensAll: true });
  cleanup.push(() => server.stop());
  const mode = statSync(sibling).mode & 0o777;
  chmodSync(sibling, 0o700);
  expect({ mode, kept: readdirSync(sibling).includes("account-log.json"), why: server.context.services.devices.accountError ?? "" })
    .toEqual({ mode: 0o200, kept: true, why: expect.stringContaining("other state folder") as unknown as string });
});

it.skipIf(posixOnly)("starts, writing nothing through it, when the legacy folder is a link that loops", async () => {
  const root = folder();
  const own = join(root, "own");
  mkdirSync(own, { mode: 0o700 });
  mkdirSync(join(root, "home", ".config"), { recursive: true, mode: 0o700 });
  symlinkSync(join(root, "home", ".config", "herdr-web-ui"), join(root, "home", ".config", "herdr-web-ui"));
  const script = `const { createServer } = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});
const server = createServer({ port: 0, stateDir: process.argv[1], hostname: "127.0.0.1", tailscaleOwner: null, machines: false, registerBridge: true });
console.log(server.port > 0 ? "listening" : "not listening");
process.exit(0);`;
  const run = Bun.spawn([process.execPath, "-e", script, own], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "home", ".config") }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  cleanup.push(async () => { run.kill(); await run.exited; });
  const [out] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  expect(out.trim().split("\n").at(-1)).toBe("listening");
}, 90_000);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("serves paired devices beside a sibling another account owns, though it may not look inside it", async () => {
  const root = folder();
  const [active, sibling] = [join(root, "herdr-web-ui"), join(root, "ovis")];
  for (const dir of [active, sibling]) mkdirSync(dir, { mode: 0o700 });
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const row = { id: "3".repeat(16), role: "drive", label: "Phone", token_hash: "e".repeat(64), relay_public_key: key, created_at: past, last_seen_at: null };
  writeFileSync(join(active, "devices.json"), JSON.stringify({ gate_closed_at: past, devices: [row] }), { mode: 0o600 });
  chmodSync(sibling, 0o200);
  cleanup.push(() => chmodSync(sibling, 0o700));
  // both folders are this test's: the server is told it runs as another account, so the sibling is not its own
  const uid = process.geteuid!();
  const other = spyOn(process, "geteuid").mockReturnValue(uid + 1);
  cleanup.push(() => other.mockRestore());
  const server = createServer({ port: 0, stateDir: active, stateFolderClaimed: true, siblingStateDir: sibling, hostname: "127.0.0.1", tailscaleOwner: null, machines: false, accountOpensAll: true });
  other.mockRestore();
  cleanup.push(() => server.stop());
  const devices = server.context.services.devices;
  expect({ served: devices.sessionRow(row.id) !== null, why: devices.accountError }).toEqual({ served: true, why: null });
});
