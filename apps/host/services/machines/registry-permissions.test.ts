import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BridgeDescriptor } from "./bridge.ts";
import { registryUnsafe } from "./machine-setup.ts";
import { posixHost } from "./remote-host.ts";
import type { SshConnection } from "./ssh.ts";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

const registration: BridgeDescriptor = { managed_remote: true, port: 31020, token: "a".repeat(64), pid: 4242, socket_path: "/home/u/.config/herdr/herdr.sock", bridge_protocol: 1, bundle_version: "61" };

/** a PC's home with one bridge registration, as a bridge writes it: its folders 0700, the file 0600 */
function pc() {
  const home = mkdtempSync(join(tmpdir(), "ovis-registry-"));
  homes.push(home);
  const bridges = join(home, ".config", "herdr-web-ui", "bridges");
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  const file = join(bridges, "a1.json");
  writeFileSync(file, JSON.stringify(registration), { mode: 0o600 });
  return { home, bridges, file };
}

/** the PC's sh over SSH, as posixHost reads the registrations there; \`id\` from \`shims\` first, where given */
const ssh = (home: string, shims?: string) => ({
  run: async (script: string) => Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home, ...(shims ? { PATH: `${shims}:${process.env["PATH"]}` } : {}) }).nothrow().text(),
}) as unknown as SshConnection;

const read = (home: string, shims?: string) => posixHost.descriptors(ssh(home, shims)).then((found) => found, (error: Error) => error.message);

describe.skipIf(process.platform === "win32")("reading a PC's bridge registrations only from paths no other account can change", () => {
  it("reads a registration whose paths are the account's own and writable by it alone", async () => {
    const { home } = pc();
    expect(await read(home)).toEqual([registration]);
  });

  it("refuses a registration another account could write: group-writable, world-writable", async () => {
    const group = pc();
    chmodSync(group.file, 0o620);
    expect(await read(group.home)).toBe(registryUnsafe(group.file));
    const world = pc();
    chmodSync(world.bridges, 0o707);
    expect(await read(world.home)).toBe(registryUnsafe(world.bridges));
  });

  it("refuses a registration that is a link, or in a bridges folder that is one", async () => {
    const file = pc();
    const elsewhere = join(file.home, "elsewhere.json");
    writeFileSync(elsewhere, JSON.stringify(registration), { mode: 0o600 });
    rmSync(file.file);
    symlinkSync(elsewhere, file.file);
    expect(await read(file.home)).toBe(registryUnsafe(file.file));
    const folder = pc();
    const moved = join(folder.home, "bridges-elsewhere");
    mkdirSync(moved, { mode: 0o700 });
    writeFileSync(join(moved, "a1.json"), JSON.stringify(registration), { mode: 0o600 });
    rmSync(folder.bridges, { recursive: true });
    symlinkSync(moved, folder.bridges);
    expect(await read(folder.home)).toBe(registryUnsafe(folder.bridges));
  });

  it.skipIf(process.getuid?.() === 0)("refuses a registration owned by another account", async () => {
    const { home } = pc();
    // the SSH account as another uid sees it: the files are not its own, nor root's
    const shims = join(home, "shims");
    mkdirSync(shims);
    writeFileSync(join(shims, "id"), `#!/bin/sh\nif [ "$1" = "-u" ]; then echo 4242; else exec /usr/bin/id "$@"; fi\n`, { mode: 0o755 });
    expect(await read(home, shims)).toBe(registryUnsafe(join(home, ".config")));
  });

  it("follows a ~/.config that is a link to a folder of the account's own", async () => {
    const { home } = pc();
    const dotfiles = join(home, "dotfiles-config");
    mkdirSync(dotfiles, { mode: 0o700 });
    await Bun.$`mv ${join(home, ".config", "herdr-web-ui")} ${join(dotfiles, "herdr-web-ui")}`;
    rmSync(join(home, ".config"), { recursive: true });
    symlinkSync(dotfiles, join(home, ".config"));
    expect(await read(home)).toEqual([registration]);
  });
});
