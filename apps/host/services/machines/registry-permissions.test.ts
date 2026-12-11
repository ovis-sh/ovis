import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { join } from "node:path";
import type { BridgeDescriptor } from "./bridge.ts";
import { registryUnsafe } from "./machine-setup.ts";
import { detectHost, posixHost } from "./remote-host.ts";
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

/** the account files a PC sends to prove its group private, as `head` reads them there; everything else `head` does is the real one's */
function accounts(home: string, files: { group: string; passwd: string; nsswitch: string }): string {
  const shims = join(home, "shims"), fixture = join(home, "etc");
  mkdirSync(shims, { recursive: true });
  mkdirSync(fixture, { recursive: true });
  writeFileSync(join(fixture, "group"), files.group);
  writeFileSync(join(fixture, "passwd"), files.passwd);
  writeFileSync(join(fixture, "nsswitch.conf"), files.nsswitch);
  writeFileSync(join(shims, "head"), `#!/bin/sh\ncase "$3" in /etc/group|/etc/passwd|/etc/nsswitch.conf) cat "${fixture}/${"$"}{3#/etc/}";; *) exec /usr/bin/head "$@";; esac\n`, { mode: 0o755 });
  return shims;
}

/** this account as the PC knows it: login, uid and primary group */
const me = async () => ({ login: (await Bun.$`id -un`.text()).trim(), uid: Number((await Bun.$`id -u`.text()).trim()), gid: Number((await Bun.$`id -g`.text()).trim()) });
/** account files in which the account's primary group is its own alone, accounts from local files */
const ownGroup = ({ login, uid, gid }: { login: string; uid: number; gid: number }) => ({
  group: `${login}:x:${gid}:\n`, passwd: `root:x:0:0::/root:/bin/sh\n${login}:x:${uid}:${gid}::/home/${login}:/bin/sh\n`, nsswitch: "passwd: files\ngroup: files\n",
});

/** gives another account (`uid`) read and write on `path` through a real POSIX ACL, written as the kernel stores it */
function grantThroughAcl(path: string, uid: number): void {
  const libc = dlopen("libc.so.6", { setxattr: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.i32], returns: FFIType.i32 } });
  // version 2, then each entry's tag, permissions and id: the owner rw, the other account rw, the group r, the mask rw, others none
  const entries: [number, number, number][] = [[0x01, 6, 0xffffffff], [0x02, 6, uid], [0x04, 4, 0xffffffff], [0x10, 6, 0xffffffff], [0x20, 0, 0xffffffff]];
  const acl = Buffer.alloc(4 + entries.length * 8);
  acl.writeUInt32LE(2, 0);
  entries.forEach(([tag, permissions, id], i) => { acl.writeUInt16LE(tag, 4 + i * 8); acl.writeUInt16LE(permissions, 6 + i * 8); acl.writeUInt32LE(id, 8 + i * 8); });
  const name = Buffer.from(`${path}\0`), attribute = Buffer.from("system.posix_acl_access\0");
  const written = libc.symbols.setxattr(ptr(name), ptr(attribute), ptr(acl), acl.byteLength, 0);
  libc.close();
  if (written !== 0) throw new Error(`no POSIX ACL could be written on ${path}`);
}

describe.skipIf(process.platform === "win32")("reading a PC's bridge registrations only from paths no other account can change", () => {
  it("reads a registration whose paths are the account's own and writable by it alone", async () => {
    const { home } = pc();
    expect(await read(home)).toEqual([registration]);
  });

  it("refuses a registration another account could write: writable by a shared group, or by anyone", async () => {
    const { gid } = await me();
    const shared = (await Bun.$`id -G`.text()).trim().split(/\s+/).map(Number).find((group) => group !== gid);
    if (shared !== undefined) {
      const group = pc();
      chmodSync(group.file, 0o620);
      await Bun.$`chgrp ${shared} ${group.file}`;
      expect(await read(group.home)).toBe(registryUnsafe(group.file));
    }
    const world = pc();
    chmodSync(world.bridges, 0o707);
    expect(await read(world.home)).toBe(registryUnsafe(world.bridges));
  });

  it("allows group write only where the account files prove the group the account's own (a umask 002's user private group)", async () => {
    const account = await me();
    const own = pc();
    chmodSync(own.bridges, 0o770);
    chmodSync(own.file, 0o660);
    expect(await read(own.home, accounts(own.home, ownGroup(account)))).toEqual([registration]);
  });

  it("refuses group write where the group is not proven the account's own: another member, another account's primary group, or accounts from a directory service", async () => {
    const account = await me();
    const files = ownGroup(account);
    const cases = {
      "another member": { ...files, group: `${account.login}:x:${account.gid}:${account.login},alice\n` },
      "another account's primary group": { ...files, passwd: `${files.passwd}alice:x:${account.uid + 1}:${account.gid}::/home/alice:/bin/sh\n` },
      "accounts from a directory service": { ...files, nsswitch: "passwd: files sss\ngroup: files sss\n" },
    };
    for (const [name, sent] of Object.entries(cases)) {
      const shared = pc();
      chmodSync(shared.bridges, 0o770);
      expect({ case: name, got: await read(shared.home, accounts(shared.home, sent)) }).toEqual({ case: name, got: registryUnsafe(shared.bridges) });
    }
  });

  it.skipIf(process.platform !== "linux")("refuses a registration another account may write through a POSIX ACL, its group bits being the ACL's mask", async () => {
    const account = await me();
    const acl = pc();
    grantThroughAcl(acl.file, account.uid + 1);
    expect(await read(acl.home, accounts(acl.home, ownGroup(account)))).toBe(registryUnsafe(acl.file));
  });

  it("refuses group write where no tool can prove the path has no POSIX ACL", async () => {
    const account = await me();
    const unproven = pc();
    chmodSync(unproven.file, 0o660);
    const shims = accounts(unproven.home, ownGroup(account));
    // the PC's only ACL reader answers with nothing it can read as "none"
    writeFileSync(join(shims, "python3"), "#!/bin/sh\necho maybe\n", { mode: 0o755 });
    writeFileSync(join(shims, "getfacl"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(await read(unproven.home, shims)).toBe(registryUnsafe(unproven.file));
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
    expect(await read(home, shims)).toBe(registryUnsafe(realpathSync(home)));
  });

  it("refuses a registration whose home folder another account could change", async () => {
    const { home } = pc();
    chmodSync(home, 0o757);
    expect(await read(home)).toBe(registryUnsafe(realpathSync(home)));
  });

  it("refuses a ~/.config that links to a folder another account could swap out from under it", async () => {
    const { home } = pc();
    const shared = join(home, "shared");
    mkdirSync(join(shared, "config"), { recursive: true, mode: 0o700 });
    chmodSync(shared, 0o777);
    await Bun.$`mv ${join(home, ".config", "herdr-web-ui")} ${join(shared, "config", "herdr-web-ui")}`;
    rmSync(join(home, ".config"), { recursive: true });
    symlinkSync(join(shared, "config"), join(home, ".config"));
    expect(await read(home)).toBe(registryUnsafe(realpathSync(shared)));
  });

  it("checks the folders above a link's target outside the home folder, up to /", async () => {
    const { home } = pc();
    // the herdr-web-ui folder moved to /tmp, which every account may write to
    const outside = mkdtempSync(join(tmpdir(), "ovis-registry-outside-"));
    homes.push(outside);
    await Bun.$`mv ${join(home, ".config", "herdr-web-ui")} ${join(outside, "herdr-web-ui")}`;
    symlinkSync(join(outside, "herdr-web-ui"), join(home, ".config", "herdr-web-ui"));
    expect(await read(home)).toBe(registryUnsafe(realpathSync(tmpdir())));
  });

  it("reads a registration only from the file it opened and checked, never another one its path names by then", async () => {
    const { home, file } = pc();
    // the open file as the PC sees it, another file than the one its path names (what a swap after the open looks like)
    const shims = join(home, "shims");
    mkdirSync(shims);
    writeFileSync(join(shims, "stat"), `#!/bin/sh\nfor a in "$@"; do if [ "$a" = /dev/fd/3 ]; then echo 1:1; exit 0; fi; done\nexec /usr/bin/stat "$@"\n`, { mode: 0o755 });
    expect(await read(home, shims)).toBe(registryUnsafe(file));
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
