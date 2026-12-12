import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ScopedFileStat } from "../../../../packages/protocol/files.ts";
import { encodeFrame, HcConnection, type HcTransport, makeFrameReader } from "../../../../packages/hc/connection.ts";
import { SPACE_LABEL, TAB_LABEL } from "../../../../packages/hc/snapshot.ts";
import * as hcWorktrees from "../../../../packages/hc/worktrees.ts";
import { RESPONSE_HEADERS } from "../../../../packages/mux/relay-mux.ts";
import { createFilesApi } from "../../../../packages/sdk/files.ts";
import * as herdr from "../../herdr/client.ts";
import { serveWire } from "../../herdr/wire.ts";
import { coreWire } from "../../herdr-core/core-wire.ts";
import * as collector from "../../herdr-host/collector.ts";
import { createServer } from "../../index.ts";
import { openHeldDirectory, type Held } from "../../platform/held-open.ts";
import { handleRequest } from "../../routes/dispatch.ts";
import { handleMachineRequest, MACHINE_PROXY_PATH } from "../../routes/machine-api.ts";
import type { Access } from "../access/access.ts";
import type { PortalService } from "../access/portal.ts";
import type { MachineManager } from "../machines/machines.ts";
import {
  DEFAULT_MAX_SCOPED_FILE_BYTES,
  ScopedFileError,
  ScopedRootRegistry,
  collectStateFileIdentities,
  openRelativeFromHeld,
  scopedFileAccessAllowed,
  scopedRead,
  scopedStat,
  validateRelativePath,
} from "./scoped-opener.ts";

interface ApiError {
  error: { code: string; message: string };
}

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  let firstError: unknown;
  for (const step of cleanups.splice(0).reverse()) {
    try {
      await step();
    } catch (error) {
      if (firstError === undefined) firstError = error;
    }
  }
  if (firstError !== undefined) throw firstError;
});

function stubBackgroundHerdr(): { verifyZeroHerdrRpcs: () => void } {
  herdr.herdrRpcCountingForTests(true);
  const spies = [
    spyOn(collector, "startStatusCollector").mockImplementation(() => ({
      ready: Promise.resolve(),
      structureReady: Promise.resolve(),
      focusReady: Promise.resolve(),
      trackPane() {},
      refresh() {},
      stop() {},
    })),
    spyOn(herdr, "subscribeEvents").mockImplementation(() => ({ close() {} })),
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({
      version: "0.0.0-test",
      protocol: 1,
      workspaces: [],
      tabs: [],
      panes: [],
      layouts: [],
      agents: [],
    })),
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => undefined),
    spyOn(herdr, "paneGet").mockImplementation(async (paneId) => {
      throw new herdr.HerdrError("pane_not_found", `pane ${paneId} not found`);
    }),
    spyOn(herdr, "ping").mockImplementation(async () => ({
      version: "0.0.0-test",
      protocol: 1,
      terminal_attach: false,
    })),
  ];
  const verifyZeroHerdrRpcs = () => {
    expect(herdr.herdrRpcCounts()).toEqual({});
  };
  cleanups.push(() => {
    const counts = herdr.herdrRpcCounts();
    for (const spy of spies) spy.mockRestore();
    herdr.herdrRpcCountingForTests(false);
    expect(counts).toEqual({});
  });
  return { verifyZeroHerdrRpcs };
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSnapshot(workspaces: Array<{ id: string; folder: string; repoKey?: string }>) {
  return {
    workspaces: workspaces.map((ws) => ({
      workspace_id: ws.id,
      label: ws.id,
      ...(ws.repoKey
        ? {
            worktree: {
              repo_key: ws.repoKey,
              repo_name: ws.repoKey,
              repo_root: ws.folder,
              checkout_path: ws.folder,
              is_linked_worktree: false,
            },
          }
        : {}),
    })),
    tabs: workspaces.map((ws) => ({
      tab_id: `${ws.id}:t1`,
      workspace_id: ws.id,
      number: 1,
      label: "1",
    })),
    panes: workspaces.map((ws) => ({
      pane_id: `${ws.id}:p1`,
      workspace_id: ws.id,
      tab_id: `${ws.id}:t1`,
      cwd: ws.folder,
    })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function wrapHeld(
  inner: Held,
  hooks: {
    onClose?: () => void;
    overrideStat?: (raw: ReturnType<Held["stat"]>) => ReturnType<Held["stat"]>;
    overrideStatEntry?: (name: string, fallback: () => ReturnType<Held["statEntry"]>) => ReturnType<Held["statEntry"]>;
    overridePath?: (raw: string | null) => string | null;
    wrapChild?: (name: string, as: "directory" | "file", child: Held) => Held;
    onOpen?: (name: string, as: "directory" | "file") => void;
  } = {},
): Held {
  return {
    stat() {
      const raw = inner.stat();
      return hooks.overrideStat ? hooks.overrideStat(raw) : raw;
    },
    statEntry(name: string) {
      return hooks.overrideStatEntry ? hooks.overrideStatEntry(name, () => inner.statEntry(name)) : inner.statEntry(name);
    },
    path() {
      const raw = inner.path();
      return hooks.overridePath ? hooks.overridePath(raw) : raw;
    },
    isAt(path: string) {
      return inner.isAt(path);
    },
    open(name: string, as: "directory" | "file") {
      hooks.onOpen?.(name, as);
      const child = inner.open(name, as);
      return hooks.wrapChild ? hooks.wrapChild(name, as, child) : child;
    },
    read(buffer: Buffer, offset: number, length: number, position: number) {
      return inner.read(buffer, offset, length, position);
    },
    close() {
      hooks.onClose?.();
      inner.close();
    },
  };
}

describe("scoped workspace file opener", () => {
  it("validates relative paths strictly and rejects traversal, absolute, drive, and ADS forms", () => {
    expect(validateRelativePath("src/app.ts")).toEqual(["src", "app.ts"]);
    expect(validateRelativePath("README.md")).toEqual(["README.md"]);

    const invalid = [
      "",
      "/",
      "/etc/passwd",
      "\\windows\\system32",
      "../secret",
      "a/../b",
      "./a",
      "a/./b",
      "a//b",
      "a/",
      "C:secret.txt",
      "C:\\secret.txt",
      "file.txt:stream",
      "dir\\file.txt",
      "bad\0name",
    ];
    for (const candidate of invalid) {
      expect(() => validateRelativePath(candidate)).toThrow(ScopedFileError);
    }
  });

  it("supports normal stat, read, offset + 4 MiB byte cap inside a workspace root with ref-counted lease", async () => {
    const base = tempDir("ovis-scoped-normal-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "repo");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(join(wsDir, "src"), { recursive: true });

    writeFileSync(join(wsDir, "src", "hello.txt"), "hello scoped world updated\n");

    const largeSize = DEFAULT_MAX_SCOPED_FILE_BYTES + 1024;
    const largeBytes = Buffer.alloc(largeSize, 0x41);
    largeBytes.write("TAIL", largeSize - 4, "ascii");
    writeFileSync(join(wsDir, "large.bin"), largeBytes);

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      ownerServerId: () => "srv-a",
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      expect(lease.rootStat.device.length).toBeGreaterThan(0);
      expect(lease.rootStat.links).toBeGreaterThanOrEqual(1);

      const st = scopedStat(lease, "src/hello.txt");
      expect(st).toEqual({
        workspaceId: "ws-1",
        relPath: "src/hello.txt",
        size: Buffer.byteLength("hello scoped world updated\n"),
        isFile: true,
      });

      const full = scopedRead(lease, "src/hello.txt");
      expect(full.truncated).toBe(false);
      expect(full.offset).toBe(0);
      expect(full.size).toBe(st.size);
      expect(Buffer.from(full.bytes).toString("utf8")).toBe("hello scoped world updated\n");

      const sliced = scopedRead(lease, "src/hello.txt", { offset: 6, maxBytes: 6 });
      expect(sliced.truncated).toBe(true);
      expect(sliced.offset).toBe(6);
      expect(Buffer.from(sliced.bytes).toString("utf8")).toBe("scoped");

      const capped = scopedRead(lease, "large.bin", { maxBytes: largeSize + 500 });
      expect(capped.bytes.byteLength).toBe(DEFAULT_MAX_SCOPED_FILE_BYTES);
      expect(capped.size).toBe(largeSize);
      expect(capped.truncated).toBe(true);

      const tail = scopedRead(lease, "large.bin", { offset: largeSize - 4, maxBytes: 16 });
      expect(Buffer.from(tail.bytes).toString("utf8")).toBe("TAIL");
      expect(tail.truncated).toBe(false);
    } finally {
      lease.release();
    }
  });

  it("handles exact fileSize === maxBytes, exact EOF offset, maxBytes + 1 truncation, and held EOF probe cleanly", async () => {
    const base = tempDir("ovis-scoped-eof-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "repo");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(wsDir, { recursive: true });

    writeFileSync(join(wsDir, "exact8.txt"), "12345678");
    writeFileSync(join(wsDir, "nine9.txt"), "123456789");

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      ownerServerId: () => "srv-eof",
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      // File size equals maxBytes: reads all 8 bytes and EOF probe returns truncated: false.
      const exact = scopedRead(lease, "exact8.txt", { maxBytes: 8 });
      expect(exact.size).toBe(8);
      expect(exact.offset).toBe(0);
      expect(Buffer.from(exact.bytes).toString("utf8")).toBe("12345678");
      expect(exact.truncated).toBe(false);

      // Offset read landing exactly on EOF also returns truncated: false.
      const exactTail = scopedRead(lease, "exact8.txt", { offset: 4, maxBytes: 4 });
      expect(exactTail.size).toBe(8);
      expect(exactTail.offset).toBe(4);
      expect(Buffer.from(exactTail.bytes).toString("utf8")).toBe("5678");
      expect(exactTail.truncated).toBe(false);

      // Read starting at exact EOF returns 0 bytes with truncated: false.
      const atEof = scopedRead(lease, "exact8.txt", { offset: 8, maxBytes: 8 });
      expect(atEof.size).toBe(8);
      expect(atEof.offset).toBe(8);
      expect(atEof.bytes.byteLength).toBe(0);
      expect(atEof.truncated).toBe(false);

      // File of maxBytes + 1 bytes returns maxBytes bytes with truncated: true.
      const over = scopedRead(lease, "nine9.txt", { maxBytes: 8 });
      expect(over.size).toBe(9);
      expect(over.offset).toBe(0);
      expect(Buffer.from(over.bytes).toString("utf8")).toBe("12345678");
      expect(over.truncated).toBe(true);

      // Direct held read at exact EOF and past EOF returns 0 without throwing on all platforms.
      const opened = openRelativeFromHeld(lease, "exact8.txt");
      try {
        const probe = Buffer.alloc(1);
        expect(opened.leaf.read(probe, 0, 1, 8)).toBe(0);
        expect(opened.leaf.read(probe, 0, 1, 16)).toBe(0);
      } finally {
        opened.leaf.close();
      }
    } finally {
      lease.release();
    }
  });

  it("refuses symlinks inside workspace pointing outside root or to stateDir/devices.json", async () => {
    const base = tempDir("ovis-scoped-symlink-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const outsideDir = join(base, "outside");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(outsideDir);
    mkdirSync(join(wsDir, "nested"), { recursive: true });

    const devicesPath = join(stateDir, "devices.json");
    writeFileSync(devicesPath, '{"devices":[]}', { mode: 0o600 });
    const outsideSecret = join(outsideDir, "secret.txt");
    writeFileSync(outsideSecret, "outside-secret");

    symlinkSync(outsideSecret, join(wsDir, "escape.txt"));
    symlinkSync(devicesPath, join(wsDir, "state-link.txt"));
    symlinkSync(outsideDir, join(wsDir, "linked-dir"));

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      for (const badPath of ["escape.txt", "state-link.txt", "linked-dir/secret.txt"]) {
        expect(() => scopedStat(lease, badPath)).toThrow(ScopedFileError);
        expect(() => scopedRead(lease, badPath)).toThrow(ScopedFileError);
      }
    } finally {
      lease.release();
    }
  });

  it("enforces single-link invariant (links > 1 refused 403 for ANY hardlink: stateDir, ~/.ssh, or normal workspace file)", async () => {
    const base = tempDir("ovis-scoped-hardlink-");
    const stateDir = join(base, "state");
    const siblingDir = join(base, "legacy-state");
    const homeDir = join(base, "home");
    const sshDir = join(homeDir, ".ssh");
    const wsDir = join(base, "ws");
    for (const dir of [stateDir, siblingDir, homeDir, sshDir, wsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });

    const devicesFile = join(stateDir, "devices.json");
    const siblingToken = join(siblingDir, "relay-identity.json");
    const sshKey = join(sshDir, "id_test");
    const normalPeer = join(wsDir, "peer.txt");
    const singleFile = join(wsDir, "single.txt");
    writeFileSync(devicesFile, '{"secret":"active"}', { mode: 0o600 });
    writeFileSync(siblingToken, '{"secret":"legacy"}', { mode: 0o600 });
    writeFileSync(sshKey, "PRIVATE-SSH-KEY-DATA", { mode: 0o600 });
    writeFileSync(normalPeer, "peer-content");
    writeFileSync(singleFile, "single-link-ok");

    // Hardlinks to stateDir, sibling stateDir, ~/.ssh, AND another normal workspace file: ALL must fail 403!
    linkSync(devicesFile, join(wsDir, "from-state.txt"));
    linkSync(siblingToken, join(wsDir, "from-sibling.txt"));
    linkSync(sshKey, join(wsDir, "from-ssh.txt"));
    linkSync(normalPeer, join(wsDir, "from-peer.txt"));

    const registry = new ScopedRootRegistry({
      stateDir,
      siblingStateDirs: [siblingDir],
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(lease, "single.txt").bytes).toString("utf8")).toBe("single-link-ok");

      for (const linked of ["from-state.txt", "from-sibling.txt", "from-ssh.txt", "from-peer.txt", "peer.txt"]) {
        for (const fn of [() => scopedStat(lease, linked), () => scopedRead(lease, linked)]) {
          let caught: unknown;
          try {
            fn();
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeInstanceOf(ScopedFileError);
          expect((caught as ScopedFileError).status).toBe(403);
          expect((caught as ScopedFileError).code).toBe("hardlink_refused");
        }
      }
    } finally {
      lease.release();
    }
  });

  it("enforces same-device invariant on EVERY intermediate directory and leaf file (device !== rootStat.device -> 403)", async () => {
    const base = tempDir("ovis-scoped-device-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(join(wsDir, "sub", "deep"), { recursive: true });
    writeFileSync(join(wsDir, "sub", "deep", "ok.txt"), "ok");
    writeFileSync(join(wsDir, "sub", "deep", "foreign-leaf.txt"), "leaf");

    let mismatchTarget: "none" | "dir" | "leaf" = "none";
    const openDirectory = (path: string): Held => {
      const real = openHeldDirectory(path);
      const wrapTree = (held: Held): Held =>
        wrapHeld(held, {
          wrapChild(name, as, child) {
            if (as === "directory" && name === "sub" && mismatchTarget === "dir") {
              return wrapHeld(child, {
                overrideStat: (raw) => ({ ...raw, device: `${raw.device}-other-fs` }),
              });
            }
            if (as === "file" && name === "foreign-leaf.txt" && mismatchTarget === "leaf") {
              return wrapHeld(child, {
                overrideStat: (raw) => ({ ...raw, device: `${raw.device}-other-fs` }),
              });
            }
            return as === "directory" ? wrapTree(child) : child;
          },
        });
      return wrapTree(real);
    };

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      openDirectory,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      mismatchTarget = "none";
      expect(Buffer.from(scopedRead(lease, "sub/deep/ok.txt").bytes).toString("utf8")).toBe("ok");

      mismatchTarget = "dir";
      let dirErr: unknown;
      try {
        scopedRead(lease, "sub/deep/ok.txt");
      } catch (err) {
        dirErr = err;
      }
      expect(dirErr).toBeInstanceOf(ScopedFileError);
      expect((dirErr as ScopedFileError).status).toBe(403);
      expect((dirErr as ScopedFileError).code).toBe("cross_device_refused");

      mismatchTarget = "leaf";
      let leafErr: unknown;
      try {
        scopedRead(lease, "sub/deep/foreign-leaf.txt");
      } catch (err) {
        leafErr = err;
      }
      expect(leafErr).toBeInstanceOf(ScopedFileError);
      expect((leafErr as ScopedFileError).status).toBe(403);
      expect((leafErr as ScopedFileError).code).toBe("cross_device_refused");
    } finally {
      lease.release();
    }
  });

  it("refuses state and credential folders, subfolders, containing parents, and symlinked/aliased subfolders by ancestor (dev, ino) at bind time", async () => {
    const base = tempDir("ovis-scoped-excluded-");
    const stateDir = join(base, "state");
    const stateSub = join(stateDir, "sub");
    const siblingDir = join(base, "legacy-state");
    const homeDir = join(base, "home");
    const sshDir = join(homeDir, ".ssh");
    const sshSub = join(sshDir, "keys", "prod");
    const awsDir = join(homeDir, ".aws");
    const gnupgDir = join(homeDir, ".gnupg");
    const claudeDir = join(homeDir, ".claude");
    const codexDir = join(homeDir, ".codex");
    const aliasArea = join(base, "aliases");
    for (const dir of [stateDir, stateSub, siblingDir, homeDir, sshSub, awsDir, gnupgDir, claudeDir, codexDir, aliasArea]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }

    // Symlink aliases pointing to protected subfolders or protected parents (Astra Item 3).
    const symlinkToSshSub = join(aliasArea, "ssh-prod-alias");
    const symlinkToSsh = join(aliasArea, "ssh-parent-alias");
    const symlinkToStateSub = join(aliasArea, "state-sub-alias");
    symlinkSync(sshSub, symlinkToSshSub);
    symlinkSync(sshDir, symlinkToSsh);
    symlinkSync(stateSub, symlinkToStateSub);

    const forbidden = [
      ["ws-state", stateDir],
      ["ws-state-sub", stateSub],
      ["ws-sibling", siblingDir],
      ["ws-parent-contains-state", base],
      ["ws-home-contains-creds", homeDir],
      ["ws-ssh", sshDir],
      ["ws-ssh-sub", sshSub],
      ["ws-ssh-sub-alias", symlinkToSshSub],
      ["ws-ssh-parent-alias-sub", join(symlinkToSsh, "keys", "prod")],
      ["ws-state-sub-alias", symlinkToStateSub],
      ["ws-aws", awsDir],
      ["ws-gnupg", gnupgDir],
      ["ws-claude", claudeDir],
      ["ws-codex", codexDir],
    ] as const;

    const registry = new ScopedRootRegistry({
      stateDir,
      siblingStateDirs: [siblingDir],
      homeDir,
      snapshot: async () => makeSnapshot(forbidden.map(([id, folder]) => ({ id, folder }))),
    });
    cleanups.push(() => registry.stop());

    for (const [id] of forbidden) {
      await expect(registry.acquire(id)).rejects.toMatchObject({ status: 403, code: "forbidden_root" });
    }

    // Also prove (dev, ino) ancestor binding catches an aliased path whose string does not share the protected prefix.
    const innocentDir = join(base, "innocent");
    mkdirSync(innocentDir, { mode: 0o700 });
    const sshHeld = openHeldDirectory(sshDir);
    const sshIdentity = sshHeld.stat().identity;
    sshHeld.close();

    const identityRegistry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      openDirectory: (path) =>
        wrapHeld(openHeldDirectory(path), {
          overrideStat: (raw) => ({ ...raw, identity: sshIdentity }),
        }),
      snapshot: async () => makeSnapshot([{ id: "ws-aliased-ino", folder: innocentDir }]),
    });
    cleanups.push(() => identityRegistry.stop());
    await expect(identityRegistry.acquire("ws-aliased-ino")).rejects.toMatchObject({ status: 403, code: "forbidden_root" });
  });

  it("ignores deep runtime/cache subdirs inside stateDir while failing closed when stateDir itself is unreadable or exceeds the top-level bound", async () => {
    const base = tempDir("ovis-scoped-state-failclosed-");
    const stateDir = join(base, "state");
    const deepRuntimeDir = join(stateDir, "releases", "r1", "a", "b", "c", "d", "e", "f");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    for (const dir of [stateDir, deepRuntimeDir, homeDir, wsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(wsDir, "hello.txt"), "hello");
    writeFileSync(join(stateDir, "a.json"), "{}");
    writeFileSync(join(stateDir, "b.json"), "{}");
    writeFileSync(join(stateDir, "c.json"), "{}");
    writeFileSync(join(deepRuntimeDir, "runtime.bin"), "runtime-payload");

    // 1. Deep (>5 levels) runtime/cache subdirectory inside stateDir does NOT cause a false 503.
    const normalRegistry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => normalRegistry.stop());
    const normalLease = await normalRegistry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(normalLease, "hello.txt").bytes).toString("utf8")).toBe("hello");
    } finally {
      normalLease.release();
    }

    // 2. Top-level sanity bound exceeded must fail closed (503 state_guard_unavailable), never silently truncate.
    const boundedRegistry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      stateWalkMaxEntries: 2,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => boundedRegistry.stop());
    const boundedLease = await boundedRegistry.acquire("ws-1");
    try {
      let caught: unknown;
      try {
        scopedRead(boundedLease, "hello.txt");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ScopedFileError);
      expect((caught as ScopedFileError).status).toBe(503);
      expect((caught as ScopedFileError).code).toBe("state_guard_unavailable");
    } finally {
      boundedLease.release();
    }

    // 3. Unreadable stateDir itself (chmod 0o000 on POSIX, non-root) must fail closed (503 state_guard_unavailable).
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(stateDir, 0o000);
      cleanups.push(() => {
        try {
          chmodSync(stateDir, 0o700);
        } catch {
          // ignore
        }
      });

      const unreadableRegistry = new ScopedRootRegistry({
        stateDir,
        homeDir,
        snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
      });
      cleanups.push(() => unreadableRegistry.stop());
      const lease = await unreadableRegistry.acquire("ws-1");
      try {
        let caught: unknown;
        try {
          scopedRead(lease, "hello.txt");
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ScopedFileError);
        expect((caught as ScopedFileError).status).toBe(503);
        expect((caught as ScopedFileError).code).toBe("state_guard_unavailable");
      } finally {
        lease.release();
      }
    }
  });

  it.skipIf(process.platform === "win32")("refuses a POSIX FIFO immediately with O_NONBLOCK without hanging", async () => {
    const base = tempDir("ovis-scoped-fifo-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(wsDir);

    const fifoPath = join(wsDir, "pipe.fifo");
    const mk = spawnSync("mkfifo", [fifoPath]);
    expect(mk.status).toBe(0);

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      let caught: unknown;
      try {
        scopedRead(lease, "pipe.fifo");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ScopedFileError);
      expect((caught as ScopedFileError).status).toBe(403);
      expect((caught as ScopedFileError).code).toBe("not_a_file");
    } finally {
      lease.release();
    }
  });

  it("refuses sensitive credential filenames inside workspace on stat and read", async () => {
    const base = tempDir("ovis-scoped-secrets-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(join(wsDir, "sub"), { recursive: true });
    mkdirSync(join(wsDir, ".git"), { recursive: true });

    const sensitive = [
      ".env",
      ".env.local",
      "sub/.env.production",
      "secret.key",
      "sub/private.key",
      "devices.json",
      ".git/config",
    ];
    for (const rel of sensitive) {
      writeFileSync(join(wsDir, rel), "TOP_SECRET=1\n");
    }

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      for (const rel of sensitive) {
        for (const fn of [() => scopedStat(lease, rel), () => scopedRead(lease, rel)]) {
          let caught: unknown;
          try {
            fn();
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeInstanceOf(ScopedFileError);
          expect((caught as ScopedFileError).status).toBe(403);
          expect((caught as ScopedFileError).code).toBe("sensitive_file");
        }
      }
    } finally {
      lease.release();
    }
  });

  it("ref-counts handles: never closes an in-use handle on LRU pressure or stop(), returns 503 when all slots are in use, and handles mid-call directory swap", async () => {
    const base = tempDir("ovis-scoped-pool-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const ws1 = join(base, "ws1");
    const ws2 = join(base, "ws2");
    const ws3 = join(base, "ws3");
    const movedWs1 = join(base, "ws1-moved");
    const attackerDir = join(base, "attacker");
    for (const dir of [stateDir, homeDir, ws1, ws2, ws3, attackerDir]) mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(ws1, "note.txt"), "original-ws1");
    writeFileSync(join(ws2, "note.txt"), "original-ws2");
    writeFileSync(join(ws3, "note.txt"), "original-ws3");
    writeFileSync(join(attackerDir, "note.txt"), "ATTACKER-SWAPPED");

    const closeCounts = new Map<string, number>();
    let openCount = 0;
    const openDirectory = (path: string): Held => {
      openCount += 1;
      const real = openHeldDirectory(path);
      return wrapHeld(real, {
        onClose: () => closeCounts.set(path, (closeCounts.get(path) ?? 0) + 1),
      });
    };

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      maxHandles: 2,
      openDirectory,
      snapshot: async () =>
        makeSnapshot([
          { id: "ws-1", folder: ws1 },
          { id: "ws-2", folder: ws2 },
          { id: "ws-3", folder: ws3 },
        ]),
    });
    cleanups.push(() => registry.stop());

    // Acquire both slots and keep them in use.
    const lease1 = await registry.acquire("ws-1");
    const lease2 = await registry.acquire("ws-2");
    expect(registry.size).toBe(2);

    // Mid-call directory swap AFTER acquire() while request is between root bind and leaf open/read.
    renameSync(ws1, movedWs1);
    symlinkSync(attackerDir, ws1);
    expect(Buffer.from(scopedRead(lease1, "note.txt").bytes).toString("utf8")).toBe("original-ws1");

    // Pool is full with all slots in use: acquiring ws-3 MUST fail 503 pool_exhausted and NEVER close ws-1 or ws-2!
    await expect(registry.acquire("ws-3")).rejects.toMatchObject({ status: 503, code: "pool_exhausted" });
    expect(closeCounts.get(lease1.canonicalRoot) ?? 0).toBe(0);
    expect(closeCounts.get(lease2.canonicalRoot) ?? 0).toBe(0);
    expect(Buffer.from(scopedRead(lease1, "note.txt").bytes).toString("utf8")).toBe("original-ws1");
    expect(Buffer.from(scopedRead(lease2, "note.txt").bytes).toString("utf8")).toBe("original-ws2");

    // Release lease1 (idempotently twice): now ws-1 is idle and can be evicted by ws-3.
    lease1.release();
    lease1.release();
    expect(closeCounts.get(lease1.canonicalRoot) ?? 0).toBe(0);

    const lease3 = await registry.acquire("ws-3");
    expect(closeCounts.get(lease1.canonicalRoot)).toBe(1);
    expect(closeCounts.get(lease2.canonicalRoot) ?? 0).toBe(0);
    expect(Buffer.from(scopedRead(lease3, "note.txt").bytes).toString("utf8")).toBe("original-ws3");

    // Release lease3 so ws-3 is idle while ws-2 remains in use, then call stop().
    lease3.release();
    registry.stop();
    // Idle ws-3 closed immediately; in-use ws-2 stays open until lease2.release().
    expect(closeCounts.get(lease3.canonicalRoot)).toBe(1);
    expect(closeCounts.get(lease2.canonicalRoot) ?? 0).toBe(0);
    expect(Buffer.from(scopedRead(lease2, "note.txt").bytes).toString("utf8")).toBe("original-ws2");

    // New acquires after stop() fail cleanly.
    await expect(registry.acquire("ws-3")).rejects.toMatchObject({ status: 503, code: "registry_stopped" });

    // Releasing lease2 closes the deferred handle immediately.
    lease2.release();
    expect(closeCounts.get(lease2.canonicalRoot)).toBe(1);
    expect(openCount).toBe(3);
  });

  it("closes newly opened handles and registers nothing when stop() or evict() races an in-flight bind", async () => {
    const base = tempDir("ovis-scoped-race-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const ws1 = join(base, "ws1");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(ws1, { mode: 0o700 });

    // 1. In-flight snapshot resolves AFTER stop().
    const gateStop = deferred<ReturnType<typeof makeSnapshot>>();
    let opensStop = 0;
    let closesStop = 0;
    const regStop = new ScopedRootRegistry({
      stateDir,
      homeDir,
      openDirectory: (path) => {
        opensStop += 1;
        return wrapHeld(openHeldDirectory(path), { onClose: () => { closesStop += 1; } });
      },
      snapshot: () => gateStop.promise,
    });
    const pendingStop = regStop.acquire("ws-1");
    regStop.stop();
    gateStop.resolve(makeSnapshot([{ id: "ws-1", folder: ws1 }]));
    await expect(pendingStop).rejects.toMatchObject({ status: 503, code: "registry_stopped" });
    expect(regStop.size).toBe(0);
    expect(closesStop).toBe(opensStop);

    // 2. Re-entrant stop() triggered right as openDirectory runs still closes the opened handle and registers nothing.
    let opensReentrant = 0;
    let closesReentrant = 0;
    let regReentrant!: ScopedRootRegistry;
    regReentrant = new ScopedRootRegistry({
      stateDir,
      homeDir,
      openDirectory: (path) => {
        opensReentrant += 1;
        const h = wrapHeld(openHeldDirectory(path), { onClose: () => { closesReentrant += 1; } });
        regReentrant.stop();
        return h;
      },
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: ws1 }]),
    });
    await expect(regReentrant.acquire("ws-1")).rejects.toMatchObject({ status: 503, code: "registry_stopped" });
    expect(regReentrant.size).toBe(0);
    expect(opensReentrant).toBe(1);
    expect(closesReentrant).toBe(1);

    // 3. In-flight snapshot resolves AFTER evict("ws-1").
    const gateEvict = deferred<ReturnType<typeof makeSnapshot>>();
    let opensEvict = 0;
    let closesEvict = 0;
    const regEvict = new ScopedRootRegistry({
      stateDir,
      homeDir,
      openDirectory: (path) => {
        opensEvict += 1;
        return wrapHeld(openHeldDirectory(path), { onClose: () => { closesEvict += 1; } });
      },
      snapshot: () => gateEvict.promise,
    });
    cleanups.push(() => regEvict.stop());
    const pendingEvict = regEvict.acquire("ws-1");
    regEvict.evict("ws-1");
    gateEvict.resolve(makeSnapshot([{ id: "ws-1", folder: ws1 }]));
    await expect(pendingEvict).rejects.toMatchObject({ status: 409, code: "root_unavailable" });
    expect(regEvict.size).toBe(0);
    expect(closesEvict).toBe(opensEvict);
  });

  it("evicts handles cleanly on workspace close (including close_group: true) and worktree remove", async () => {
    const base = tempDir("ovis-scoped-evict-routes-");
    const stateDir = join(base, "state");
    const ws1 = join(base, "ws1");
    const ws2 = join(base, "ws2");
    const wsOther = join(base, "ws-other");
    for (const dir of [stateDir, ws1, ws2, wsOther]) mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(ws1, "a.txt"), "1");
    writeFileSync(join(ws2, "a.txt"), "2");
    writeFileSync(join(wsOther, "a.txt"), "3");

    stubBackgroundHerdr();
    const folderMap: Record<string, string> = {
      "ws-1": ws1,
      "ws-2": ws2,
      "ws-other": wsOther,
    };
    const folderSpy = spyOn(herdr, "workspaceFolder").mockImplementation(async (id) => folderMap[id] ?? null);
    const closeSpy = spyOn(herdr, "workspaceClose").mockResolvedValue(undefined);
    const removeSpy = spyOn(herdr, "worktreeRemove").mockResolvedValue({
      type: "worktree_removed",
      workspace_id: "ws-other",
      path: wsOther,
      forced: false,
    });
    cleanups.push(() => {
      folderSpy.mockRestore();
      closeSpy.mockRestore();
      removeSpy.mockRestore();
    });

    const server = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir,
      token: "tok-evict",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
    });
    cleanups.push(() => server.stop());

    const headers = {
      authorization: "Bearer tok-evict",
      "content-type": "application/json",
      origin: `http://127.0.0.1:${server.port}`,
    };

    // Prime all three workspace handles via scoped stat.
    for (const id of ["ws-1", "ws-2", "ws-other"]) {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/fs/scoped/stat?workspace_id=${id}&rel_path=a.txt`, { headers });
      const body = await res.text();
      expect({ status: res.status, body }).toMatchObject({ status: 200 });
    }
    expect(server.context.services.scopedRoots.size).toBe(3);

    // Borrow ws-other while close_group: true runs: active lease MUST stay open until release(),
    // while ALL cached entries (including any sibling added after pre-close) are invalidated cleanly!
    const inUseLease = await server.context.services.scopedRoots.acquire("ws-other");
    try {
      const closeGroupRes = await fetch(`http://127.0.0.1:${server.port}/api/workspace/close`, {
        method: "POST",
        headers,
        body: JSON.stringify({ workspace_id: "ws-1", close_group: true }),
      });
      expect(closeGroupRes.status).toBe(200);
      expect(server.context.services.scopedRoots.size).toBe(0);
      expect(server.context.services.scopedRoots.activeHandles).toBe(1);
      // In-use lease remains readable until released.
      expect(Buffer.from(scopedRead(inUseLease, "a.txt").bytes).toString("utf8")).toBe("3");
    } finally {
      inUseLease.release();
    }
    expect(server.context.services.scopedRoots.activeHandles).toBe(0);

    // Re-prime ws-other and verify worktree remove evicts it specifically.
    const reprimeRes = await fetch(`http://127.0.0.1:${server.port}/api/fs/scoped/stat?workspace_id=ws-other&rel_path=a.txt`, { headers });
    expect(reprimeRes.status).toBe(200);
    expect(server.context.services.scopedRoots.size).toBe(1);

    const removeRes = await fetch(`http://127.0.0.1:${server.port}/api/worktree/remove`, {
      method: "POST",
      headers,
      body: JSON.stringify({ workspace_id: "ws-other" }),
    });
    expect(removeRes.status).toBe(200);
    expect(server.context.services.scopedRoots.size).toBe(0);
  });

  it("enforces scopedFileAccessAllowed strictly for owner and paired watch device ONLY (refuses open and portal)", () => {
    expect(scopedFileAccessAllowed({ level: "full", via: "local", role: "drive" })).toBe(true);
    expect(scopedFileAccessAllowed({ level: "full", via: "token", role: "drive" })).toBe(true);
    expect(scopedFileAccessAllowed({ level: "full", via: "tailscale", role: "drive", login: "owner@example.com" })).toBe(true);
    expect(scopedFileAccessAllowed({ level: "full", via: "device", role: "drive", device: { id: "d1", label: "D1", role: "drive" } })).toBe(true);
    expect(scopedFileAccessAllowed({ level: "full", via: "device", role: "watch", device: { id: "d2", label: "W1", role: "watch" } })).toBe(true);
    expect(scopedFileAccessAllowed({ level: "full", via: "relay", role: "drive", device: { id: "d3", label: "R1", role: "drive" } })).toBe(true);

    // Registered paired watch device over Relay is ALLOWED; unpaired/provisional relay, open LAN, and portal are REFUSED.
    expect(scopedFileAccessAllowed({ level: "full", via: "relay", role: "watch", device: { id: "d4", label: "RW", role: "watch" } })).toBe(true);
    expect(scopedFileAccessAllowed({ level: "full", via: "relay", role: "watch" })).toBe(false);
    expect(scopedFileAccessAllowed({ level: "full", via: "relay", role: "watch", device: { id: "d5", label: "Temp", role: "watch", provisional: true } })).toBe(false);
    expect(scopedFileAccessAllowed({ level: "full", via: "open", role: "drive" })).toBe(false);
    expect(scopedFileAccessAllowed({ level: "full", via: "open", role: "watch" })).toBe(false);
    expect(scopedFileAccessAllowed({ level: "full", via: "portal", role: "watch", portal: { user: "a@b.c", method: "oidc" } })).toBe(false);
    expect(scopedFileAccessAllowed({ level: "full", via: "portal", role: "drive", portal: { user: "a@b.c", method: "oidc" } })).toBe(false);
    expect(scopedFileAccessAllowed({ level: "none", reason: "token_required" })).toBe(false);
  });

  it("returns HTTP 501 with structured JSON error on unsupported platforms (scoped stat/file only)", async () => {
    const base = tempDir("ovis-scoped-501-");
    const stateDir = join(base, "state");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(wsDir);
    writeFileSync(join(wsDir, "a.txt"), "hi");

    stubBackgroundHerdr();
    const folderSpy = spyOn(herdr, "workspaceFolder").mockImplementation(async (id) => (id === "ws-1" ? wsDir : null));
    cleanups.push(() => folderSpy.mockRestore());

    const server = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir,
      token: "tok-501",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      platform: "freebsd",
    });
    cleanups.push(() => server.stop());

    const headers = { authorization: "Bearer tok-501" };
    for (const path of [
      "/api/fs/scoped/stat?workspace_id=ws-1&rel_path=a.txt",
      "/api/fs/scoped/file?workspace_id=ws-1&rel_path=a.txt",
    ]) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
      expect(res.status).toBe(501);
      expect(res.headers.get("content-type")).toContain("application/json");
      const raw = await res.text();
      expect(raw).not.toContain(base);
      const body = JSON.parse(raw) as ApiError;
      expect(body.error.code).toBe("unsupported_platform");
      expect(body.error.message).toContain("freebsd");
    }
  });

  it("two-server relay (PC A -> PC B): enforces paired-watch-only auth, strips/rejects smuggled query params, refuses open/portal visitors, and never leaks absolute host paths", async () => {
    const base = tempDir("ovis-scoped-two-server-");
    const stateA = join(base, "state-a");
    const stateB = join(base, "state-b");
    const stateOpen = join(base, "state-open");
    const wsA = join(base, "ws-a");
    const wsB = join(base, "ws-b");
    for (const dir of [stateA, stateB, stateOpen, wsA, wsB]) mkdirSync(dir, { mode: 0o700 });

    writeFileSync(join(wsA, "index.html"), "<script>alert(2)</script>\n");
    writeFileSync(join(wsB, "remote.txt"), "from-pc-b-edited\n");

    const ownerHeaders = { authorization: "Bearer tok-a" };
    const portalWatchHeaders = { "x-portal-proof": "portal-proof", "x-portal-auth": "oidc", "x-portal-user": "watch@example.com" };
    const portalDriveHeaders = { "x-portal-proof": "portal-proof", "x-portal-auth": "oidc", "x-portal-user": "drive@example.com" };

    stubBackgroundHerdr();
    let snapTarget: "A" | "B" = "A";
    const folderSpy = spyOn(herdr, "workspaceFolder").mockImplementation(async (id) =>
      snapTarget === "A" ? (id === "ws-a" ? wsA : null) : (id === "ws-b" ? wsB : null),
    );
    cleanups.push(() => folderSpy.mockRestore());

    const portalStub = {
      authorize: () => {},
      resume: async () => {},
      vouches: (proof: string | null) => proof === "portal-proof",
      roleFor: (user: string | null) => (user === "drive@example.com" ? "drive" : "watch"),
      serves: () => false,
      shutdown: async () => {},
    } as unknown as PortalService;

    // Real PC B server (owning ws-b).
    const serverB = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: stateB,
      token: "tok-b",
      bridgeToken: "bridge-b-secret",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
    });
    cleanups.push(() => serverB.stop());

    // Spy proxy in front of PC B to record every exact forwarded URL without altering PC B's real handling.
    const forwardedToB: string[] = [];
    const spyB = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        forwardedToB.push(`${u.pathname}${u.search}`);
        return fetch(`http://127.0.0.1:${serverB.port}${u.pathname}${u.search}`, {
          method: req.method,
          headers: req.headers,
        });
      },
    });
    cleanups.push(() => spyB.stop(true));

    // Real PC A server (with Portal enabled and pc-b registered via machines manager).
    const serverA = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: stateA,
      token: "tok-a",
      tailscaleOwner: null,
      machines: true,
      portal: portalStub,
      sidecar: false,
    });
    cleanups.push(() => serverA.stop());

    const devicesA = serverA.context.services.devices;
    const watchToken = devicesA.pair(devicesA.startPairing().code, "Watcher", "watch")!.token;
    expect(devicesA.match(watchToken)).not.toBeNull();
    const watchHeaders = { cookie: `ovis_device=${watchToken}` };

    const endpointSpy = spyOn(serverA.context.services.core.machines!, "endpoint").mockImplementation((id: string) =>
      id === "pc-b" ? { url: `http://127.0.0.1:${spyB.port}`, token: "bridge-b-secret" } : undefined,
    );
    cleanups.push(() => endpointSpy.mockRestore());

    // Ungated open-LAN server for testing open LAN visitor refusal locally and over relay.
    const serverOpen = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: stateOpen,
      token: "",
      tailscaleOwner: null,
      machines: true,
      sidecar: false,
    });
    cleanups.push(() => serverOpen.stop());
    const openEndpointSpy = spyOn(serverOpen.context.services.core.machines!, "endpoint").mockImplementation((id: string) =>
      id === "pc-b" ? { url: `http://127.0.0.1:${spyB.port}`, token: "bridge-b-secret" } : undefined,
    );
    cleanups.push(() => openEndpointSpy.mockRestore());

    const assertNoAbsolutePath = (text: string) => {
      expect(text).not.toContain(base);
      expect(text).not.toContain(wsA);
      expect(text).not.toContain(wsB);
      expect(text).not.toContain(stateA);
      expect(text).not.toContain(stateB);
    };

    // 1. Local PC A: Owner AND paired watch device succeed; headers & relative-only payload verified.
    snapTarget = "A";
    for (const headers of [ownerHeaders, watchHeaders]) {
      const statRes = await fetch(`http://127.0.0.1:${serverA.port}/api/fs/scoped/stat?workspace_id=ws-a&rel_path=index.html`, { headers });
      const statRaw = await statRes.text();
      expect({ status: statRes.status, body: statRaw }).toMatchObject({ status: 200 });
      assertNoAbsolutePath(statRaw);
      const statBody = JSON.parse(statRaw) as ScopedFileStat;
      expect(statBody).toEqual({
        workspaceId: "ws-a",
        relPath: "index.html",
        size: Buffer.byteLength("<script>alert(2)</script>\n"),
        isFile: true,
      });

      const fileRes = await fetch(`http://127.0.0.1:${serverA.port}/api/fs/scoped/file?workspace_id=ws-a&rel_path=index.html`, { headers });
      const fileRaw = await fileRes.text();
      expect({ status: fileRes.status, body: fileRaw }).toMatchObject({ status: 200 });
      expect(fileRes.headers.get("cache-control")).toBe("no-store");
      expect(fileRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(fileRes.headers.get("content-disposition")).toBe("attachment");
      expect(fileRes.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      expect(fileRes.headers.get("x-ovis-truncated")).toBe("0");
      expect(fileRes.headers.get("x-ovis-file-size")).toBe(String(statBody.size));
      expect(fileRaw).toBe("<script>alert(2)</script>\n");
    }

    // Watch device is STILL refused on legacy file and diff routes.
    expect((await fetch(`http://127.0.0.1:${serverA.port}/api/fs/file?path=${encodeURIComponent(join(wsA, "index.html"))}`, { headers: watchHeaders })).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${serverA.port}/api/workspace/diff/files?directory=${encodeURIComponent(wsA)}`, { headers: watchHeaders })).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${serverA.port}/api/workspace/diff/files?workspace_id=ws-a`, { headers: watchHeaders })).status).toBe(403);

    // 2. Portal visitors (both watch AND drive!) are REFUSED 403 locally on PC A AND over relay to PC B!
    const callsBeforePortal = forwardedToB.length;
    for (const headers of [portalWatchHeaders, portalDriveHeaders]) {
      for (const path of [
        "/api/fs/scoped/stat?workspace_id=ws-a&rel_path=index.html",
        "/api/fs/scoped/file?workspace_id=ws-a&rel_path=index.html",
        "/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt",
        "/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt",
      ]) {
        const res = await fetch(`http://127.0.0.1:${serverA.port}${path}`, {
          headers: { ...headers, origin: `http://127.0.0.1:${serverA.port}` },
        });
        expect(res.status).toBe(403);
        const raw = await res.text();
        assertNoAbsolutePath(raw);
      }
    }
    expect(forwardedToB.length).toBe(callsBeforePortal);

    // 3. Open LAN visitor (via: "open") is REFUSED 403 locally AND over relay to PC B!
    const callsBeforeOpen = forwardedToB.length;
    for (const path of [
      "/api/fs/scoped/stat?workspace_id=ws-a&rel_path=index.html",
      "/api/fs/scoped/file?workspace_id=ws-a&rel_path=index.html",
      "/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt",
      "/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt",
    ]) {
      const req = new Request(`http://192.168.1.5:${serverOpen.port}${path}`, {
        headers: { host: `192.168.1.5:${serverOpen.port}`, origin: `http://192.168.1.5:${serverOpen.port}` },
      });
      const res = await handleRequest(req, {
        ...serverOpen.context,
        requestIP: () => ({ address: "192.168.1.99" }),
      });
      expect(res?.status).toBe(403);
      assertNoAbsolutePath(await res!.text());
    }
    expect(forwardedToB.length).toBe(callsBeforeOpen);

    // 4. Real PC A -> PC B relay: Owner and paired watch device succeed; exact allowlisted query forwarded!
    snapTarget = "B";
    for (const headers of [ownerHeaders, watchHeaders]) {
      const statRes = await fetch(`http://127.0.0.1:${serverA.port}/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt`, {
        headers: { ...headers, origin: `http://127.0.0.1:${serverA.port}` },
      });
      const statRaw = await statRes.text();
      expect({ status: statRes.status, body: statRaw }).toMatchObject({ status: 200 });
      assertNoAbsolutePath(statRaw);
      expect(JSON.parse(statRaw)).toEqual({
        workspaceId: "ws-b",
        relPath: "remote.txt",
        size: Buffer.byteLength("from-pc-b-edited\n"),
        isFile: true,
      });
      expect(forwardedToB.at(-1)).toBe("/api/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt");

      const fileRes = await fetch(`http://127.0.0.1:${serverA.port}/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt&offset=5&max_bytes=4`, {
        headers: { ...headers, origin: `http://127.0.0.1:${serverA.port}` },
      });
      const fileRaw = await fileRes.text();
      expect({ status: fileRes.status, body: fileRaw }).toMatchObject({ status: 200 });
      expect(fileRes.headers.get("content-disposition")).toBe("attachment");
      expect(fileRes.headers.get("x-ovis-offset")).toBe("5");
      expect(fileRes.headers.get("x-ovis-truncated")).toBe("1");
      expect(fileRaw).toBe("pc-b");
      expect(forwardedToB.at(-1)).toBe("/api/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt&offset=5&max_bytes=4");
    }

    // 5. Smuggled/extra query parameters are REJECTED (400) and NEVER forwarded to PC B!
    const callsBeforeSmuggle = forwardedToB.length;
    const smuggledUrls = [
      "/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt&render=1",
      "/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt&path=/etc/passwd&extra=1",
      "/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt&offset=0",
      "/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt&extra=1",
      "/api/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt&render=1&path=/etc/passwd",
      "/api/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt&extra=1",
    ];
    for (const path of smuggledUrls) {
      const res = await fetch(`http://127.0.0.1:${serverA.port}${path}`, {
        headers: { ...ownerHeaders, origin: `http://127.0.0.1:${serverA.port}` },
      });
      expect(res.status).toBe(400);
      assertNoAbsolutePath(await res.text());
    }
    expect(forwardedToB.length).toBe(callsBeforeSmuggle);

    // 6. Foreign workspace_id (ws-a) proxied to PC B is refused 404 by PC B without leaking paths!
    const foreignRes = await fetch(`http://127.0.0.1:${serverA.port}/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-a&rel_path=index.html`, {
      headers: { ...watchHeaders, origin: `http://127.0.0.1:${serverA.port}` },
    });
    expect(foreignRes.status).toBe(404);
    const foreignRaw = await foreignRes.text();
    assertNoAbsolutePath(foreignRaw);
    expect((JSON.parse(foreignRaw) as ApiError).error.code).toBe("workspace_not_found");

    // 7. Cross-site requests are refused 403 locally and over relay.
    for (const path of [
      "/api/fs/scoped/file?workspace_id=ws-a&rel_path=index.html",
      "/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt",
    ]) {
      const res = await fetch(`http://127.0.0.1:${serverA.port}${path}`, {
        headers: { ...ownerHeaders, "sec-fetch-site": "cross-site" },
      });
      expect(res.status).toBe(403);
    }

    // 8. Direct handleMachineRequest call enforces scopedFileAccessAllowed(access) even without dispatch.ts!
    const manager = {
      endpoint: (id: string) => (id === "pc-b" ? { url: `http://127.0.0.1:${spyB.port}`, token: "bridge-b-secret" } : null),
      trackTerminal: () => () => {},
      ownWindowDrives: () => false,
      list: () => [],
    } as unknown as MachineManager;

    const deniedAccesses: Array<Access | undefined> = [
      undefined,
      { level: "full", via: "open", role: "drive" },
      { level: "full", via: "portal", role: "watch", portal: { user: "a@b.c", method: "oidc" } },
      { level: "full", via: "portal", role: "drive", portal: { user: "a@b.c", method: "oidc" } },
      { level: "full", via: "relay", role: "watch" },
      { level: "full", via: "relay", role: "watch", device: { id: "r-prov", label: "Temp", role: "watch", provisional: true } },
    ];
    const callsBeforeDirect = forwardedToB.length;
    for (const access of deniedAccesses) {
      const res = await handleMachineRequest(
        new Request("http://127.0.0.1/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt"),
        manager,
        undefined,
        undefined,
        access?.level === "full" && access.role === "watch",
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        false,
        undefined,
        undefined,
        false,
        access,
      );
      expect(res.status).toBe(403);
    }
    expect(forwardedToB.length).toBe(callsBeforeDirect);

    // Registered paired watch device (both direct AND over Relay) succeeds via direct handleMachineRequest!
    for (const pairedWatchAccess of [
      { level: "full", via: "device", role: "watch", device: { id: "d1", label: "Watch", role: "watch" } },
      { level: "full", via: "relay", role: "watch", device: { id: "r1", label: "RelayWatch", role: "watch" } },
    ] satisfies Access[]) {
      const allowedDirect = await handleMachineRequest(
        new Request("http://127.0.0.1/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-b&rel_path=remote.txt"),
        manager,
        undefined,
        undefined,
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        false,
        undefined,
        undefined,
        false,
        pairedWatchAccess,
      );
      expect(allowedDirect.status).toBe(200);
    }

    // Machine proxy allowlist includes scoped file routes only.
    expect(MACHINE_PROXY_PATH.test("fs/scoped/stat")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("fs/scoped/file")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("fs/scoped/other")).toBe(false);
  });

  it("openRelativeFromHeld closes intermediate handles and rejects directories", async () => {
    const base = tempDir("ovis-scoped-dir-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(join(wsDir, "sub"), { recursive: true });

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());

    const lease = await registry.acquire("ws-1");
    try {
      expect(() => openRelativeFromHeld(lease, "sub")).toThrow(ScopedFileError);
    } finally {
      lease.release();
    }
  });

  it("scanWindowsTopLevel inspects top-level state files via metadata-only statEntry without FILE_READ_DATA or subdir recursion, skips non-files, and fails closed on genuine errors", () => {
    const base = tempDir("ovis-scoped-win-walk-");
    const stateDir = join(base, "state");
    const deepRuntimeDir = join(stateDir, "releases", "r1", "a", "b", "c", "d", "e", "f");
    mkdirSync(deepRuntimeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(stateDir, "herdr-core.own"), "");
    writeFileSync(join(stateDir, "devices.json"), "{}");
    writeFileSync(join(stateDir, "reparse.sock"), "");
    writeFileSync(join(stateDir, "vanished.tmp"), "");
    writeFileSync(join(deepRuntimeDir, "runtime.bin"), "runtime-payload");

    const statEntryCalls: string[] = [];
    const openCalls: Array<{ name: string; as: string }> = [];
    let failOnEntry: string | null = null;

    const wrapStateDir = (held: Held): Held =>
      wrapHeld(held, {
        onOpen(name, as) {
          openCalls.push({ name, as });
          throw new Error(`NtCreateFile refused ${name}: 0xc0000043`);
        },
        overrideStatEntry(name, fallback) {
          statEntryCalls.push(name);
          if (failOnEntry === name) {
            throw new Error(`NtCreateFile refused ${name}: 0xc0000022`);
          }
          if (name === "reparse.sock") {
            return { identity: "0:0", device: "0", mountId: null, links: 1, file: false, size: 0 };
          }
          if (name === "vanished.tmp") {
            return null;
          }
          return fallback();
        },
      });

    const openStateDir = (dirPath: string): Held => wrapStateDir(openHeldDirectory(dirPath));

    const ids = collectStateFileIdentities([stateDir], "win32", 16_384, openStateDir);
    expect(openCalls).toEqual([]);
    expect(statEntryCalls).toContain("herdr-core.own");
    expect(statEntryCalls).toContain("devices.json");
    expect(statEntryCalls).not.toContain("runtime.bin");

    // Top-level regular state files (including held lock files) are recorded; reparse/vanished entries are skipped cleanly.
    const rootHeld = openHeldDirectory(stateDir);
    try {
      expect(ids.has(rootHeld.statEntry("herdr-core.own")!.identity)).toBe(true);
      expect(ids.has(rootHeld.statEntry("devices.json")!.identity)).toBe(true);
      expect(ids.has("0:0")).toBe(false);
    } finally {
      rootHeld.close();
    }

    // Genuine permission/I/O error on a top-level state file still fails closed (503 state_guard_unavailable).
    failOnEntry = "devices.json";
    let caught: unknown;
    try {
      collectStateFileIdentities([stateDir], "win32", 16_384, openStateDir);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ScopedFileError);
    expect((caught as ScopedFileError).status).toBe(503);
    expect((caught as ScopedFileError).code).toBe("state_guard_unavailable");
  });

  it("skips a missing stateDir whose parent directory also does not exist while an existing unreadable stateDir still fails closed", async () => {
    const base = tempDir("ovis-scoped-missing-parent-");
    const activeStateDir = join(base, "active-state");
    const missingNestedStateDir = join(base, "nonexistent-parent", "herdr-web-ui");
    const homeDir = join(base, "home-without-config");
    const wsDir = join(base, "ws");
    for (const dir of [activeStateDir, homeDir, wsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(activeStateDir, "devices.json"), "{}");
    writeFileSync(join(wsDir, "hello.txt"), "hello-missing-parent");

    // 1. Both POSIX and Windows scans skip a missing stateDir whose parent directory also does not exist.
    const openedWinDirs: string[] = [];
    const winIds = collectStateFileIdentities([missingNestedStateDir, activeStateDir], "win32", 16_384, (dirPath) => {
      openedWinDirs.push(dirPath);
      return openHeldDirectory(dirPath);
    });
    expect(openedWinDirs.length).toBe(1);
    expect(winIds.size).toBeGreaterThanOrEqual(1);

    const posixIds = collectStateFileIdentities([missingNestedStateDir, activeStateDir], "linux", 16_384);
    expect(posixIds.size).toBeGreaterThanOrEqual(1);

    // 2. End-to-end scopedRead succeeds when sibling/default stateDirs sit under missing parent directories.
    const registry = new ScopedRootRegistry({
      stateDir: activeStateDir,
      siblingStateDirs: [missingNestedStateDir],
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());
    const lease = await registry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(lease, "hello.txt").bytes).toString("utf8")).toBe("hello-missing-parent");
    } finally {
      lease.release();
    }

    // 3. Existing unreadable stateDir still fails closed (503 state_guard_unavailable) on both win32 and POSIX.
    let winErr: unknown;
    try {
      collectStateFileIdentities([missingNestedStateDir, activeStateDir], "win32", 16_384, () => {
        throw Object.assign(new Error("Access denied: 0xc0000022"), { code: "EACCES" });
      });
    } catch (error) {
      winErr = error;
    }
    expect(winErr).toBeInstanceOf(ScopedFileError);
    expect((winErr as ScopedFileError).status).toBe(503);
    expect((winErr as ScopedFileError).code).toBe("state_guard_unavailable");

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const unreadableStateDir = join(base, "unreadable-state");
      mkdirSync(unreadableStateDir, { mode: 0o000 });
      cleanups.push(() => {
        try {
          chmodSync(unreadableStateDir, 0o700);
        } catch {
          // ignore
        }
      });

      let posixErr: unknown;
      try {
        collectStateFileIdentities([missingNestedStateDir, unreadableStateDir], process.platform, 16_384);
      } catch (error) {
        posixErr = error;
      }
      expect(posixErr).toBeInstanceOf(ScopedFileError);
      expect((posixErr as ScopedFileError).status).toBe(503);
      expect((posixErr as ScopedFileError).code).toBe("state_guard_unavailable");
    }
  });

  it("skips a dangling symlink at a legacy/sibling stateDir while scanning live symlinked stateDirs and failing closed on unreadable stateDirs", async () => {
    const base = tempDir("ovis-scoped-dangling-state-");
    const activeStateDir = join(base, "active-state");
    const realLegacyDir = join(base, "real-legacy-state");
    const linkedLegacyDir = join(base, "linked-legacy-state");
    const danglingLegacyDir = join(base, "dangling-legacy-state");
    const vanishedDir = join(base, "vanished-during-open");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    for (const dir of [activeStateDir, realLegacyDir, vanishedDir, homeDir, wsDir]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    writeFileSync(join(activeStateDir, "devices.json"), "{}");
    writeFileSync(join(realLegacyDir, "legacy-token.json"), "{}");
    writeFileSync(join(wsDir, "hello.txt"), "hello-dangling-state");

    symlinkSync(join(base, "does-not-exist-target"), danglingLegacyDir, "dir");
    symlinkSync(realLegacyDir, linkedLegacyDir, "dir");

    const activeHeld = openHeldDirectory(activeStateDir);
    const legacyHeld = openHeldDirectory(realLegacyDir);
    let activeDevicesId: string;
    let legacyTokenId: string;
    try {
      activeDevicesId = activeHeld.statEntry("devices.json")!.identity;
      legacyTokenId = legacyHeld.statEntry("legacy-token.json")!.identity;
    } finally {
      activeHeld.close();
      legacyHeld.close();
    }

    // 1. Both POSIX and Windows scans skip a dangling symlink cleanly and still scan live symlinked stateDirs.
    const openedWinDirs: string[] = [];
    const winIds = collectStateFileIdentities([danglingLegacyDir, linkedLegacyDir, activeStateDir], "win32", 16_384, (dirPath) => {
      openedWinDirs.push(dirPath);
      return openHeldDirectory(dirPath);
    });
    expect(openedWinDirs.length).toBe(2);
    expect(winIds.has(activeDevicesId)).toBe(true);
    expect(winIds.has(legacyTokenId)).toBe(true);

    const posixIds = collectStateFileIdentities([danglingLegacyDir, linkedLegacyDir, activeStateDir], "linux", 16_384);
    expect(posixIds.has(activeDevicesId)).toBe(true);
    expect(posixIds.has(legacyTokenId)).toBe(true);

    // 2. On win32, if openDirectory rejects a reparse/vanished dir whose target is absent by statSync, it is skipped cleanly.
    const winReparseIds = collectStateFileIdentities([vanishedDir, activeStateDir], "win32", 16_384, (dirPath) => {
      if (dirPath === vanishedDir) {
        rmSync(vanishedDir, { recursive: true, force: true });
        throw new Error("not a plain entry");
      }
      return openHeldDirectory(dirPath);
    });
    expect(winReparseIds.has(activeDevicesId)).toBe(true);

    // 3. End-to-end scopedRead succeeds when a dangling symlink sits at a sibling stateDir path.
    const registry = new ScopedRootRegistry({
      stateDir: activeStateDir,
      siblingStateDirs: [danglingLegacyDir],
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.stop());
    const lease = await registry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(lease, "hello.txt").bytes).toString("utf8")).toBe("hello-dangling-state");
    } finally {
      lease.release();
    }

    // 4. Existing unreadable stateDir still fails closed (503 state_guard_unavailable) on both win32 and POSIX.
    let winErr: unknown;
    try {
      collectStateFileIdentities([danglingLegacyDir, activeStateDir], "win32", 16_384, () => {
        throw Object.assign(new Error("Access denied: 0xc0000022"), { code: "EACCES" });
      });
    } catch (error) {
      winErr = error;
    }
    expect(winErr).toBeInstanceOf(ScopedFileError);
    expect((winErr as ScopedFileError).status).toBe(503);
    expect((winErr as ScopedFileError).code).toBe("state_guard_unavailable");

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const unreadableStateDir = join(base, "unreadable-state-dangling");
      mkdirSync(unreadableStateDir, { mode: 0o000 });
      cleanups.push(() => {
        try {
          chmodSync(unreadableStateDir, 0o700);
        } catch {
          // ignore
        }
      });

      let posixErr: unknown;
      try {
        collectStateFileIdentities([danglingLegacyDir, unreadableStateDir], process.platform, 16_384);
      } catch (error) {
        posixErr = error;
      }
      expect(posixErr).toBeInstanceOf(ScopedFileError);
      expect((posixErr as ScopedFileError).status).toBe(503);
      expect((posixErr as ScopedFileError).code).toBe("state_guard_unavailable");
    }
  });

  it("refuses same-device mount crossing on intermediate directories and leaves (403 cross_mount_refused)", async () => {
    const base = tempDir("ovis-scoped-cross-mount-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    const subDir = join(wsDir, "sub");
    for (const dir of [stateDir, homeDir, wsDir, subDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(subDir, "leaf.txt"), "payload");

    const makeRegistry = (mode: "dir-diff" | "leaf-diff" | "dir-null" | "leaf-null") =>
      new ScopedRootRegistry({
        stateDir,
        homeDir,
        readMountInfo: () => "10 1 8:1 / / rw - ext4 /dev/sda1 rw\n",
        openDirectory: (path) =>
          wrapHeld(openHeldDirectory(path), {
            overrideStat: (raw) => ({ ...raw, mountId: "10" }),
            wrapChild: (name, as, child) => {
              if (as === "directory" && name === "sub") {
                return wrapHeld(child, {
                  overrideStat: (raw) => ({
                    ...raw,
                    mountId: mode === "dir-diff" ? "99" : mode === "dir-null" ? null : "10",
                  }),
                  wrapChild: (_leafName, _leafAs, leafChild) =>
                    wrapHeld(leafChild, {
                      overrideStat: (raw) => ({
                        ...raw,
                        mountId: mode === "leaf-diff" ? "99" : mode === "leaf-null" ? null : "10",
                      }),
                    }),
                });
              }
              return child;
            },
          }),
        resolveWorkspaceFolder: async (id) => (id === "ws-1" ? wsDir : null),
      });

    for (const mode of ["dir-diff", "leaf-diff", "dir-null", "leaf-null"] as const) {
      const reg = makeRegistry(mode);
      cleanups.push(() => reg.stop());
      const lease = await reg.acquire("ws-1");
      try {
        let err: unknown;
        try {
          scopedRead(lease, "sub/leaf.txt");
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ScopedFileError);
        expect((err as ScopedFileError).status).toBe(403);
        expect((err as ScopedFileError).code).toBe("cross_mount_refused");
      } finally {
        lease.release();
      }
    }
  });

  it.skipIf(process.platform === "win32")("verifies Linux bind-mount root sources via mountinfo and fails closed when protected or unverifiable", async () => {
    const base = tempDir("ovis-scoped-bind-root-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    const benignSrc = join(base, "srv", "projects", "app");
    for (const dir of [stateDir, homeDir, wsDir, benignSrc]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(wsDir, "ok.txt"), "benign-ok");

    const wsReal = openHeldDirectory(wsDir);
    const wsPath = wsReal.path()!;
    wsReal.close();

    const sshSubSource = join(homeDir, ".ssh", "sub");
    const stateSubSource = join(stateDir, "sub");
    const esc = (p: string) => p.replaceAll(" ", "\\040");

    const wrapWithMount = (held: Held, mountId: string | null): Held =>
      wrapHeld(held, {
        overrideStat: (raw) => ({ ...raw, mountId }),
        wrapChild: (_name, _as, child) => wrapWithMount(child, mountId),
      });
    const openWithMount = (mountId: string | null) => (path: string) =>
      wrapWithMount(openHeldDirectory(path), mountId);

    // 1. Bind mount whose source is inside ~/.ssh/sub -> 403 bind_mount_refused.
    const sshBindReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("201"),
      readMountInfo: () =>
        [
          "10 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
          `201 10 259:2 ${esc(sshSubSource)} ${esc(wsPath)} rw - ext4 /dev/nvme0n1p2 rw`,
        ].join("\n"),
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => sshBindReg.stop());
    await expect(sshBindReg.acquire("ws-ssh-bind")).rejects.toMatchObject({ status: 403, code: "bind_mount_refused" });

    // 2. Bind mount whose source is inside <stateDir>/sub -> 403 bind_mount_refused.
    const stateBindReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("202"),
      readMountInfo: () =>
        [
          "10 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
          `202 10 259:2 ${esc(stateSubSource)} ${esc(wsPath)} rw - ext4 /dev/nvme0n1p2 rw`,
        ].join("\n"),
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => stateBindReg.stop());
    await expect(stateBindReg.acquire("ws-state-bind")).rejects.toMatchObject({ status: 403, code: "bind_mount_refused" });

    // 3. Bind mount whose source cannot be proven (no matching / mount for major:minor) -> 403 bind_mount_refused.
    const unprovableBindReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("203"),
      readMountInfo: () =>
        [
          "10 1 8:1 / / rw - ext4 /dev/sda1 rw",
          `203 10 259:9 /some/subtree ${esc(wsPath)} rw - ext4 /dev/nvme9 rw`,
        ].join("\n"),
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => unprovableBindReg.stop());
    await expect(unprovableBindReg.acquire("ws-unprovable")).rejects.toMatchObject({ status: 403, code: "bind_mount_refused" });

    // 4. Unreadable mountinfo OR missing mount_id -> 403 mount_unverifiable.
    const unreadableMountReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("204"),
      readMountInfo: () => {
        throw new Error("EACCES /proc/self/mountinfo");
      },
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => unreadableMountReg.stop());
    await expect(unreadableMountReg.acquire("ws-unreadable")).rejects.toMatchObject({ status: 403, code: "mount_unverifiable" });

    const missingMountIdReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("999"),
      readMountInfo: () => "10 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw\n",
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => missingMountIdReg.stop());
    await expect(missingMountIdReg.acquire("ws-missing-id")).rejects.toMatchObject({ status: 403, code: "mount_unverifiable" });

    // 5. Normal / mount AND benign bind mount outside protected dirs both succeed.
    const normalReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("10"),
      readMountInfo: () => "10 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw\n",
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => normalReg.stop());
    const normalLease = await normalReg.acquire("ws-normal");
    try {
      expect(Buffer.from(scopedRead(normalLease, "ok.txt").bytes).toString("utf8")).toBe("benign-ok");
    } finally {
      normalLease.release();
    }

    const benignBindReg = new ScopedRootRegistry({
      stateDir,
      homeDir,
      platform: "linux",
      openDirectory: openWithMount("205"),
      readMountInfo: () =>
        [
          "10 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
          `205 10 259:2 ${esc(benignSrc)} ${esc(wsPath)} rw - ext4 /dev/nvme0n1p2 rw`,
        ].join("\n"),
      resolveWorkspaceFolder: async () => wsDir,
    });
    cleanups.push(() => benignBindReg.stop());
    const benignLease = await benignBindReg.acquire("ws-benign-bind");
    try {
      expect(Buffer.from(scopedRead(benignLease, "ok.txt").bytes).toString("utf8")).toBe("benign-ok");
    } finally {
      benignLease.release();
    }
  });

  it("refuses Windows 8.3 short-name aliases to sensitive files/dirs and fails closed when handle path() is null", async () => {
    const base = tempDir("ovis-scoped-win83-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    const subDir = join(wsDir, "sub");
    const gitAliasDir = join(wsDir, "GIT~1");
    for (const dir of [stateDir, homeDir, wsDir, subDir, gitAliasDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(wsDir, "SECRET~1.KEY"), "top-secret");
    writeFileSync(join(subDir, "ENV~1"), "API_KEY=1");
    writeFileSync(join(gitAliasDir, "config"), "[core]\n");
    writeFileSync(join(wsDir, "plain.txt"), "ok");

    const winRoot = "C:\\work\\repo";
    const baseHeld = openHeldDirectory(wsDir);
    cleanups.push(() => baseHeld.close());
    const baseStat = baseHeld.stat();

    const makeWinRoot = (
      rootPath: string | null,
      childPathMap: Record<string, string | null>,
    ) => {
      const wrapDir = (dir: Held, dirPath: string | null): Held =>
        wrapHeld(dir, {
          overrideStat: (raw) => ({ ...raw, mountId: "vol:c:\\" }),
          overridePath: () => dirPath,
          wrapChild: (name, as, child) => {
            const mapped = Object.prototype.hasOwnProperty.call(childPathMap, name) ? childPathMap[name]! : `${dirPath ?? winRoot}\\${name}`;
            if (as === "directory") return wrapDir(child, mapped);
            return wrapHeld(child, {
              overrideStat: (raw) => ({ ...raw, mountId: "vol:c:\\" }),
              overridePath: () => mapped,
            });
          },
        });
      return {
        ownerServerId: "local",
        workspaceId: "ws-win",
        declaredFolder: wsDir,
        canonicalRoot: wsDir,
        held: wrapDir(baseHeld, rootPath),
        rootStat: { ...baseStat, mountId: "vol:c:\\" },
        identity: baseStat.identity,
        stateDirs: [] as readonly string[],
        excludedDirs: [stateDir, join(homeDir, ".ssh")],
        platform: "win32" as const,
        stateWalkMaxEntries: 16_384,
      };
    };

    // 1. Leaf 8.3 alias SECRET~1.KEY -> secret.key refused 403 sensitive_file.
    const root1 = makeWinRoot(winRoot, { "SECRET~1.KEY": `${winRoot}\\secret.key` });
    expect(() => scopedRead(root1, "SECRET~1.KEY")).toThrow(ScopedFileError);
    try {
      scopedRead(root1, "SECRET~1.KEY");
    } catch (e) {
      expect((e as ScopedFileError).status).toBe(403);
      expect((e as ScopedFileError).code).toBe("sensitive_file");
    }

    // 2. Nested leaf 8.3 alias sub/ENV~1 -> sub\.env.local refused 403 sensitive_file.
    const root2 = makeWinRoot(winRoot, {
      sub: `${winRoot}\\sub`,
      "ENV~1": `${winRoot}\\sub\\.env.local`,
    });
    try {
      scopedRead(root2, "sub/ENV~1");
      throw new Error("expected refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(ScopedFileError);
      expect((e as ScopedFileError).status).toBe(403);
      expect((e as ScopedFileError).code).toBe("sensitive_file");
    }

    // 3. Intermediate dir alias GIT~1 -> .git + leaf config refused 403 sensitive_file.
    const root3 = makeWinRoot(winRoot, {
      "GIT~1": `${winRoot}\\.git`,
      config: `${winRoot}\\.git\\config`,
    });
    try {
      scopedRead(root3, "GIT~1/config");
      throw new Error("expected refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(ScopedFileError);
      expect((e as ScopedFileError).status).toBe(403);
      expect((e as ScopedFileError).code).toBe("sensitive_file");
    }

    // 4. Null path() on root, intermediate dir, or leaf fails closed 403 path_unverifiable.
    for (const [rootPath, map, rel] of [
      [null, {}, "plain.txt"],
      [winRoot, { "plain.txt": null }, "plain.txt"],
      [winRoot, { sub: null }, "sub/ENV~1"],
    ] as const) {
      const r = makeWinRoot(rootPath, map as Record<string, string | null>);
      try {
        scopedRead(r, rel);
        throw new Error("expected path_unverifiable");
      } catch (e) {
        expect(e).toBeInstanceOf(ScopedFileError);
        expect((e as ScopedFileError).status).toBe(403);
        expect((e as ScopedFileError).code).toBe("path_unverifiable");
      }
    }
  });

  it("resolves a single workspace_id on real built-in herdr-core with zero git / repositoryOf calls", async () => {
    const base = tempDir("ovis-scoped-zero-git-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws-nogit");
    const otherDir = join(base, "ws-other");
    for (const dir of [stateDir, homeDir, wsDir, otherDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(wsDir, "hello.txt"), "zero-git-ok");

    // Spy on repositoryOf to assert ZERO git / repository probes ever run.
    const repoSpy = spyOn(hcWorktrees, "repositoryOf").mockImplementation(() => {
      throw new Error("repositoryOf MUST NOT be called by scoped workspace folder resolution!");
    });
    cleanups.push(() => repoSpy.mockRestore());

    // Minimal FakeCore implementing HcTransport for real coreWire(new HcConnection(...)).
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const exited = Promise.withResolvers<unknown>();
    let plain = true;
    const terminals = [
      {
        address: "t1",
        cols: 80,
        rows: 24,
        cwd: wsDir,
        state: "live",
        labels: { [SPACE_LABEL]: "ws-target", [TAB_LABEL]: "tab-1" },
      },
      {
        address: "t2",
        cols: 80,
        rows: 24,
        cwd: otherDir,
        state: "live",
        labels: { [SPACE_LABEL]: "ws-unrelated", [TAB_LABEL]: "tab-2" },
      },
    ];
    const frames = makeFrameReader((frame) => {
      if (frame.channel !== 0) return;
      const msg = JSON.parse(new TextDecoder().decode(frame.payload)) as { id?: number; method: string };
      if (msg.id === undefined) return;
      let result: unknown = {};
      if (msg.method === "terminal.list") result = { terminals };
      else if (msg.method === "doc.get") result = { value: null, version: 0 };
      else if (msg.method === "server.status") result = { pid: process.pid };
      controller.enqueue(encodeFrame(0, 0, JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })));
    }, () => {});
    const fakeTransport: HcTransport = {
      readable: new ReadableStream({ start: (c) => { controller = c; } }),
      exited: exited.promise,
      write(bytes) {
        if (plain) {
          plain = false;
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
            id: 0,
            jsonrpc: "2.0",
            result: { generation: 1, framed: true, version: "0.1.23", core: { id: "c1", name: "test" }, methods: ["terminal.list", "doc.get", "server.status"], features: [] },
          })}\n`));
          return;
        }
        frames(bytes);
      },
      kill() {
        try { controller.close(); } catch {}
        exited.resolve(null);
      },
    };

    const hc = new HcConnection(() => fakeTransport);
    const core = coreWire(hc);
    const socketPath = join(base, "fake-herdr-core.sock");
    const stopWire = serveWire(socketPath, core.wire);
    cleanups.push(async () => {
      stopWire();
      await core.stop();
      hc.close();
    });

    const resolved = await herdr.workspaceFolder("ws-target", socketPath);
    expect(resolved).toBe(wsDir);
    expect(await herdr.workspaceFolder("ws-nonexistent", socketPath)).toBeNull();
    expect(repoSpy).toHaveBeenCalledTimes(0);

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      resolveWorkspaceFolder: (id) => herdr.workspaceFolder(id, socketPath),
    });
    cleanups.push(() => registry.stop());
    const lease = await registry.acquire("ws-target");
    try {
      expect(scopedStat(lease, "hello.txt")).toEqual({
        workspaceId: "ws-target",
        relPath: "hello.txt",
        size: 11,
        isFile: true,
      });
      expect(Buffer.from(scopedRead(lease, "hello.txt").bytes).toString("utf8")).toBe("zero-git-ok");
    } finally {
      lease.release();
    }
    expect(repoSpy).toHaveBeenCalledTimes(0);
  });

  it("handles same-workspace folder change on first request without self-409 while invalidating earlier in-flight lookups", async () => {
    const base = tempDir("ovis-scoped-folder-change-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const dirA = join(base, "dirA");
    const dirB = join(base, "dirB");
    for (const dir of [stateDir, homeDir, dirA, dirB]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dirA, "file.txt"), "from-A");
    writeFileSync(join(dirB, "file.txt"), "from-B");

    let currentFolder = dirA;
    let pendingGate: ReturnType<typeof deferred<string | null>> | null = null;
    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      resolveWorkspaceFolder: async (id) => {
        if (id !== "ws-1") return null;
        if (pendingGate !== null) {
          const g = pendingGate;
          pendingGate = null;
          return g.promise;
        }
        return currentFolder;
      },
    });
    cleanups.push(() => registry.stop());

    // Bind initial folder dirA.
    const leaseA = await registry.acquire("ws-1");
    expect(Buffer.from(scopedRead(leaseA, "file.txt").bytes).toString("utf8")).toBe("from-A");
    leaseA.release();

    // Start an earlier concurrent lookup that will resolve stale dirA later.
    const staleGate = deferred<string | null>();
    pendingGate = staleGate;
    const staleAcquire = registry.acquire("ws-1");

    // Folder changes to dirB; first request for dirB MUST succeed immediately (no self-409!).
    currentFolder = dirB;
    const leaseB = await registry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(leaseB, "file.txt").bytes).toString("utf8")).toBe("from-B");
    } finally {
      leaseB.release();
    }

    // Earlier concurrent lookup resolving stale dirA MUST be invalidated (409 root_unavailable).
    staleGate.resolve(dirA);
    await expect(staleAcquire).rejects.toMatchObject({ status: 409, code: "root_unavailable" });
  });

  it("never accumulates memory for unknown workspace_ids", async () => {
    const base = tempDir("ovis-scoped-unknown-mem-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    for (const dir of [stateDir, homeDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      resolveWorkspaceFolder: async () => null,
    });
    cleanups.push(() => registry.stop());

    for (let i = 0; i < 200; i += 1) {
      await expect(registry.acquire(`unknown-ws-${i}`)).rejects.toMatchObject({
        status: 404,
        code: "workspace_not_found",
      });
    }
    expect(registry.size).toBe(0);
    expect(registry.pendingKeysSize).toBe(0);
  });

  it("preserves partial read metadata (size, offset, truncated) through Relay RESPONSE_HEADERS filtering and Content-Range fallback", async () => {
    const base = tempDir("ovis-scoped-relay-partial-");
    const stateDir = join(base, "state");
    const wsDir = join(base, "ws");
    for (const dir of [stateDir, wsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(wsDir, "data.bin"), "0123456789abcdefghij"); // 20 bytes

    stubBackgroundHerdr();
    const folderSpy = spyOn(herdr, "workspaceFolder").mockImplementation(async (id) => (id === "ws-1" ? wsDir : null));
    cleanups.push(() => folderSpy.mockRestore());

    const server = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir,
      token: "tok-relay-partial",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
    });
    cleanups.push(() => server.stop());

    const rawRes = await fetch(
      `http://127.0.0.1:${server.port}/api/fs/scoped/file?workspace_id=ws-1&rel_path=data.bin&offset=4&max_bytes=5`,
      { headers: { authorization: "Bearer tok-relay-partial" } },
    );
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-range")).toBe("bytes 4-8/20");
    const bodyBytes = new Uint8Array(await rawRes.arrayBuffer());

    // 1. Route through packages/mux/relay-mux.ts RESPONSE_HEADERS filter (current relay).
    const allowed: readonly string[] = RESPONSE_HEADERS;
    const filteredHeaders = new Headers(
      [...rawRes.headers.entries()].filter(([name]) => allowed.includes(name)),
    );
    expect(filteredHeaders.get("x-ovis-file-size")).toBe("20");
    expect(filteredHeaders.get("x-ovis-offset")).toBe("4");
    expect(filteredHeaders.get("x-ovis-truncated")).toBe("1");
    expect(filteredHeaders.get("content-range")).toBe("bytes 4-8/20");

    const sdkCurrent = createFilesApi({
      fetch: async () => new Response(bodyBytes, { status: 200, headers: filteredHeaders }),
      openSocket: () => { throw new Error("unused"); },
    });
    const resCurrent = await sdkCurrent.read({ workspaceId: "ws-1", relPath: "data.bin", offset: 4, maxBytes: 5 });
    expect(resCurrent.text()).toBe("45678");
    expect(resCurrent.size).toBe(20);
    expect(resCurrent.offset).toBe(4);
    expect(resCurrent.truncated).toBe(true);

    // 2. Route through legacy relay that strips x-ovis-* headers and preserves only Content-Range.
    const legacyHeaders = new Headers({
      "content-type": "application/octet-stream",
      "content-length": String(bodyBytes.byteLength),
      "content-range": rawRes.headers.get("content-range")!,
    });
    const sdkLegacy = createFilesApi({
      fetch: async () => new Response(bodyBytes, { status: 200, headers: legacyHeaders }),
      openSocket: () => { throw new Error("unused"); },
    });
    const resLegacy = await sdkLegacy.read({ workspaceId: "ws-1", relPath: "data.bin", offset: 4, maxBytes: 5 });
    expect(resLegacy.text()).toBe("45678");
    expect(resLegacy.size).toBe(20);
    expect(resLegacy.offset).toBe(4);
    expect(resLegacy.truncated).toBe(true);
  });

  it("skips a looping symlink (ELOOP) at a legacy/sibling stateDir while keeping it excluded", async () => {
    const base = tempDir("ovis-scoped-eloop-state-");
    const activeStateDir = join(base, "active-state");
    const loopA = join(base, "loop-a");
    const loopB = join(base, "loop-b");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    for (const dir of [activeStateDir, homeDir, wsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(activeStateDir, "devices.json"), "{}");
    writeFileSync(join(wsDir, "hello.txt"), "eloop-ok");

    symlinkSync(loopB, loopA, "dir");
    symlinkSync(loopA, loopB, "dir");

    const ids = collectStateFileIdentities([loopA, activeStateDir], process.platform, 16_384);
    expect(ids.size).toBeGreaterThanOrEqual(1);

    const registry = new ScopedRootRegistry({
      stateDir: activeStateDir,
      siblingStateDirs: [loopA],
      homeDir,
      resolveWorkspaceFolder: async (id) => (id === "ws-1" ? wsDir : null),
    });
    cleanups.push(() => registry.stop());
    const lease = await registry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(lease, "hello.txt").bytes).toString("utf8")).toBe("eloop-ok");
    } finally {
      lease.release();
    }
  });

  it("resolves a live NTFS junction/symlinked stateDir and collects its top-level file identities while skipping dangling junctions", async () => {
    const base = tempDir("ovis-scoped-junction-state-");
    const targetDir = join(base, "real-ovis");
    const liveJunction = join(base, "legacy-herdr-web-ui");
    const danglingJunction = join(base, "dangling-legacy");
    const missingTarget = join(base, "missing-target");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    for (const dir of [targetDir, homeDir, wsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(targetDir, "devices.json"), "{\"devices\":[]}");
    writeFileSync(join(wsDir, "ok.txt"), "junction-ok");

    const linkType = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(targetDir, liveJunction, linkType);
    symlinkSync(missingTarget, danglingJunction, linkType);

    const directIds = collectStateFileIdentities([targetDir], process.platform, 16_384);
    expect(directIds.size).toBe(1);

    const junctionIds = collectStateFileIdentities([liveJunction, danglingJunction], process.platform, 16_384);
    expect([...junctionIds]).toEqual([...directIds]);

    const registry = new ScopedRootRegistry({
      stateDir: liveJunction,
      siblingStateDirs: [danglingJunction],
      homeDir,
      resolveWorkspaceFolder: async (id) => (id === "ws-1" ? wsDir : null),
    });
    cleanups.push(() => registry.stop());
    const lease = await registry.acquire("ws-1");
    try {
      expect(Buffer.from(scopedRead(lease, "ok.txt").bytes).toString("utf8")).toBe("junction-ok");
    } finally {
      lease.release();
    }
  });

  it("delegates HerdrError from workspaceFolder to errorResponse on /api/fs/scoped/{stat,file}", async () => {
    const base = tempDir("ovis-scoped-herdr-err-");
    const stateDir = join(base, "state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });

    stubBackgroundHerdr();
    let mode: "connect_failed" | "refused" = "connect_failed";
    const folderSpy = spyOn(herdr, "workspaceFolder").mockImplementation(async () => {
      if (mode === "connect_failed") {
        throw new herdr.HerdrError("connect_failed", "socket unavailable", false, true);
      }
      throw new herdr.HerdrError("custom_refusal", "refused by herdr", true, true);
    });
    cleanups.push(() => folderSpy.mockRestore());

    const server = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir,
      token: "tok-herdr-err",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
    });
    cleanups.push(() => server.stop());

    const headers = { authorization: "Bearer tok-herdr-err" };
    for (const path of [
      "/api/fs/scoped/stat?workspace_id=w1&rel_path=a.txt",
      "/api/fs/scoped/file?workspace_id=w1&rel_path=a.txt",
    ]) {
      mode = "connect_failed";
      const down = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
      expect(down.status).toBe(502);
      expect(await down.json()).toEqual({ error: { code: "connect_failed", message: "socket unavailable" } });

      mode = "refused";
      const refused = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
      expect(refused.status).toBe(404);
      expect(await refused.json()).toEqual({ error: { code: "custom_refusal", message: "refused by herdr" } });
    }
  });
});
