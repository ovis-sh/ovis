import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BridgeDescriptor } from "./bridge.ts";
import { homeUnsafe, registryUnsafe } from "./machine-setup.ts";
import { detectHost, posixHost } from "./remote-host.ts";
import type { SshConnection } from "./ssh.ts";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) { try { chmodSync(join(home, ".ovis"), 0o700); } catch {} rmSync(home, { recursive: true, force: true }); } });

const registration: BridgeDescriptor = { managed_remote: true, port: 31020, token: "a".repeat(64), pid: 4242, socket_path: "/home/u/.config/herdr/herdr.sock", bridge_protocol: 1, bundle_version: "61" };

/** a PC's home with one bridge registration, as a bridge writes it: the home 0700, ~/.ovis and its bridges folder 0700, the file 0600 */
function pc() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-registry-")));
  homes.push(home);
  chmodSync(home, 0o700);
  const ovis = join(home, ".ovis"), bridges = join(ovis, "bridges");
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  chmodSync(ovis, 0o700);
  chmodSync(bridges, 0o700);
  const file = join(bridges, "a1.json");
  writeFileSync(file, JSON.stringify(registration), { mode: 0o600 });
  return { home, ovis, bridges, file };
}

/** the PC's sh over SSH, as posixHost reads the registrations there; the commands `shims` holds first, where given */
const ssh = (home: string, shims?: string) => ({
  run: async (script: string) => Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home, ...(shims ? { PATH: `${shims}:${process.env["PATH"]}` } : {}) }).nothrow().text(),
}) as unknown as SshConnection;
const read = (home: string, shims?: string) => posixHost.descriptors(ssh(home, shims)).then((found) => found, (error: Error) => error.message);

/** a folder of commands that stand in for the PC's own, each given as its shell script */
function shims(home: string, commands: Record<string, string>): string {
  const dir = join(home, "shims");
  mkdirSync(dir, { recursive: true });
  for (const [name, script] of Object.entries(commands)) writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return dir;
}
/** `stat` that answers `answer` for the open registration (Linux names it /dev/fd/3, macOS reads it from stdin) and stats everything else for real */
const fdStat = (answer: string) => `last=; for a in "$@"; do last=$a; done; case "$last" in /dev/fd/3|%*) echo "${answer}"; exit 0;; esac; exec /usr/bin/stat "$@"`;

describe.skipIf(process.platform === "win32")("reading a PC's bridge registrations from ~/.ovis/bridges under one strict rule", () => {
  it("reads a registration whose home, folders and file are the account's own and writable by it alone", async () => {
    const { home } = pc();
    expect(await read(home)).toEqual([registration]);
  });

  it("refuses, naming the path, a registration file or folder another account could write", async () => {
    const group = pc();
    chmodSync(group.file, 0o620);
    expect(await read(group.home)).toBe(registryUnsafe(group.file));
    const world = pc();
    chmodSync(world.bridges, 0o707);
    expect(await read(world.home)).toBe(registryUnsafe(world.bridges));
    const ovis = pc();
    chmodSync(ovis.ovis, 0o770);
    expect(await read(ovis.home)).toBe(registryUnsafe(ovis.ovis));
  });

  it("refuses a home folder another account could change, with the advice to fix it", async () => {
    const shared = pc();
    chmodSync(shared.home, 0o770);
    expect(await read(shared.home)).toBe(homeUnsafe(shared.home));
  });

  it.skipIf(process.getuid?.() === 0)("refuses a home folder that is not the account's own", async () => {
    const { home } = pc();
    // the SSH account as another uid sees it: the home is neither its own nor root's
    expect(await read(home, shims(home, { id: `if [ "$1" = "-u" ]; then echo 4242; else exec /usr/bin/id "$@"; fi` }))).toBe(homeUnsafe(home));
  });

  it("refuses a link anywhere below the home folder: the registration, the bridges folder, ~/.ovis", async () => {
    const file = pc();
    writeFileSync(join(file.home, "elsewhere.json"), JSON.stringify(registration), { mode: 0o600 });
    rmSync(file.file);
    symlinkSync(join(file.home, "elsewhere.json"), file.file);
    expect(await read(file.home)).toBe(registryUnsafe(file.file));
    const bridges = pc();
    mkdirSync(join(bridges.home, "moved"), { mode: 0o700 });
    rmSync(bridges.bridges, { recursive: true });
    symlinkSync(join(bridges.home, "moved"), bridges.bridges);
    expect(await read(bridges.home)).toBe(registryUnsafe(bridges.bridges));
    const ovis = pc();
    rmSync(ovis.ovis, { recursive: true });
    mkdirSync(join(ovis.home, "ovis-moved", "bridges"), { recursive: true, mode: 0o700 });
    symlinkSync(join(ovis.home, "ovis-moved"), ovis.ovis);
    expect(await read(ovis.home)).toBe(registryUnsafe(ovis.ovis));
  });

  it("takes a ~/.ovis or bridges folder that is confirmed missing for an empty registry", async () => {
    const none = pc();
    rmSync(none.ovis, { recursive: true });
    expect(await read(none.home)).toEqual([]);
    const empty = pc();
    rmSync(empty.bridges, { recursive: true });
    expect(await read(empty.home)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("refuses a bridges folder it cannot check, never taking it for missing", async () => {
    const hidden = pc();
    rmSync(hidden.bridges, { recursive: true });
    chmodSync(hidden.ovis, 0o000);
    expect(await read(hidden.home)).toBe(registryUnsafe(hidden.bridges));
  });

  it("refuses a registration whose open file cannot be read as a file, or is not the one its path names", async () => {
    const empty = pc();
    expect(await read(empty.home, shims(empty.home, { stat: fdStat("") }))).toBe(registryUnsafe(empty.file));
    const swapped = pc();
    const uid = (await Bun.$`id -u`.text()).trim();
    expect(await read(swapped.home, shims(swapped.home, { stat: fdStat(`1:1 600 ${uid}`) }))).toBe(registryUnsafe(swapped.file));
  });

  it.skipIf(process.platform !== "linux")("refuses a home folder on an NFSv4 mount, whose ACLs follow no mode bits", async () => {
    const { home } = pc();
    expect(await read(home, shims(home, { awk: "echo nfs4" }))).toBe(homeUnsafe(home));
  });

  it.skipIf(process.platform !== "darwin")("refuses an ACL entry that allows another account anything, and nothing else on macOS", async () => {
    const allowed = pc();
    await Bun.$`chmod +a ${"group:everyone allow write"} ${allowed.file}`;
    expect(await read(allowed.home)).toBe(registryUnsafe(allowed.file));
    // a deny entry grants nothing: macOS puts one on every home folder
    const denied = pc();
    await Bun.$`chmod +a ${"group:everyone deny delete"} ${denied.home}`;
    await Bun.$`chmod +a ${"group:everyone deny delete"} ${denied.bridges}`;
    expect(await read(denied.home)).toEqual([registration]);
    // an @ is extended attributes, not rights
    const tagged = pc();
    await Bun.$`xattr -w sh.ovis.test 1 ${tagged.file}`;
    expect(await read(tagged.home)).toEqual([registration]);
  });
});

describe("a PC's registry refusal past host detection", () => {
  it("keeps a Windows PC's refusal with its path, never the error of the POSIX shell tried before it", async () => {
    const path = "C:\\Users\\u\\.config\\herdr-web-ui\\bridges\\a1.json";
    const ssh = {
      run: async () => { throw new Error("'uname' is not recognized as an internal or external command, operable program or batch file."); },
      runPowerShell: async () => ["Windows", "AMD64", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming", "", "C:\\Users\\u\\AppData\\Local", "", `UNSAFE ${path}`, ""].join("\n"),
    } as unknown as SshConnection;
    expect(await detectHost(ssh).then(() => "detected", (error: Error) => error.message)).toBe(registryUnsafe(path));
  });
});
