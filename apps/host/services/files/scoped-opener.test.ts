import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RepoDiffFileList, RepoDiffFilePatch } from "../../../../packages/protocol/repo-diff.ts";
import type { ScopedFileStat } from "../../../../packages/protocol/files.ts";
import * as herdr from "../../herdr/client.ts";
import { createServer } from "../../index.ts";
import { handleMachineRequest, MACHINE_PROXY_PATH } from "../../routes/machine-api.ts";
import { DeviceStore } from "../access/devices.ts";
import type { MachineManager } from "../machines/machines.ts";
import {
  DEFAULT_MAX_SCOPED_FILE_BYTES,
  ScopedFileError,
  ScopedRootRegistry,
  openRelativeFromHeld,
  scopedRead,
  scopedStat,
  validateRelativePath,
} from "./scoped-opener.ts";
import { repoDiffFile, repoDiffFiles } from "./repo-diff.ts";

interface ApiError {
  error: { code: string; message: string };
}

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const step of cleanups.splice(0).reverse()) {
    await step();
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runGit(cwd: string, ...args: string[]): void {
  const res = spawnSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Ovis Test",
      GIT_AUTHOR_EMAIL: "test@ovis.local",
      GIT_COMMITTER_NAME: "Ovis Test",
      GIT_COMMITTER_EMAIL: "test@ovis.local",
    },
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${res.stderr}`);
  }
}

function initGitRepo(dir: string): void {
  runGit(dir, "init", "-q", "-b", "main");
  runGit(dir, "config", "user.email", "test@ovis.local");
  runGit(dir, "config", "user.name", "Ovis Test");
}

function makeSnapshot(workspaces: Array<{ id: string; folder: string; worktree?: boolean }>) {
  return {
    workspaces: workspaces.map((ws) => ({
      workspace_id: ws.id,
      label: ws.id,
      ...(ws.worktree
        ? {
            worktree: {
              repo_key: ws.id,
              repo_name: ws.id,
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

  it("supports normal stat, read, offset + 4 MiB byte cap, and diff inside a workspace root", async () => {
    const base = tempDir("ovis-scoped-normal-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "repo");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(join(wsDir, "src"), { recursive: true });

    initGitRepo(wsDir);
    writeFileSync(join(wsDir, "src", "hello.txt"), "hello scoped world\n");
    runGit(wsDir, "add", ".");
    runGit(wsDir, "commit", "-q", "-m", "initial");
    writeFileSync(join(wsDir, "src", "hello.txt"), "hello scoped world updated\n");
    writeFileSync(join(wsDir, "untracked.txt"), "brand new line\n");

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
    cleanups.push(() => registry.dispose());

    const root = await registry.resolve("ws-1");
    const st = scopedStat(root, "src/hello.txt");
    expect(st).toEqual({
      workspaceId: "ws-1",
      relPath: "src/hello.txt",
      size: Buffer.byteLength("hello scoped world updated\n"),
      isFile: true,
    });

    const full = scopedRead(root, "src/hello.txt");
    expect(full.truncated).toBe(false);
    expect(full.offset).toBe(0);
    expect(full.size).toBe(st.size);
    expect(Buffer.from(full.bytes).toString("utf8")).toBe("hello scoped world updated\n");

    const sliced = scopedRead(root, "src/hello.txt", { offset: 6, maxBytes: 6 });
    expect(sliced.truncated).toBe(true);
    expect(sliced.offset).toBe(6);
    expect(Buffer.from(sliced.bytes).toString("utf8")).toBe("scoped");

    const capped = scopedRead(root, "large.bin", { maxBytes: largeSize + 500 });
    expect(capped.bytes.byteLength).toBe(DEFAULT_MAX_SCOPED_FILE_BYTES);
    expect(capped.size).toBe(largeSize);
    expect(capped.truncated).toBe(true);

    const tail = scopedRead(root, "large.bin", { offset: largeSize - 4, maxBytes: 16 });
    expect(Buffer.from(tail.bytes).toString("utf8")).toBe("TAIL");
    expect(tail.truncated).toBe(false);

    const diffList = await repoDiffFiles(root.canonicalRoot, new URLSearchParams(), { scopedRoot: root });
    expect(diffList.files.map((f) => [f.path, f.status])).toEqual([
      ["large.bin", "untracked"],
      ["src/hello.txt", "modified"],
      ["untracked.txt", "untracked"],
    ]);

    const trackedPatch = await repoDiffFile(root.canonicalRoot, new URLSearchParams({ path: "src/hello.txt" }), { scopedRoot: root });
    expect(trackedPatch.patch).toContain("+hello scoped world updated");

    const untrackedPatch = await repoDiffFile(root.canonicalRoot, new URLSearchParams({ path: "untracked.txt" }), { scopedRoot: root });
    expect(untrackedPatch.patch).toContain("diff --git a/untracked.txt b/untracked.txt");
    expect(untrackedPatch.patch).toContain("+brand new line");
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
    cleanups.push(() => registry.dispose());

    const root = await registry.resolve("ws-1");
    for (const badPath of ["escape.txt", "state-link.txt", "linked-dir/secret.txt"]) {
      expect(() => scopedStat(root, badPath)).toThrow(ScopedFileError);
      expect(() => scopedRead(root, badPath)).toThrow(ScopedFileError);
    }
  });

  it("stays anchored to original inode after concurrent directory swap on read/stat and refuses fail-closed on diff", async () => {
    const base = tempDir("ovis-scoped-swap-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    const movedDir = join(base, "ws-moved");
    const attackerDir = join(base, "attacker");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(wsDir);
    mkdirSync(attackerDir);

    initGitRepo(wsDir);
    writeFileSync(join(wsDir, "note.txt"), "original-workspace-content\n");
    runGit(wsDir, "add", ".");
    runGit(wsDir, "commit", "-q", "-m", "initial");
    writeFileSync(join(wsDir, "note.txt"), "original-workspace-edited\n");

    initGitRepo(attackerDir);
    writeFileSync(join(attackerDir, "note.txt"), "ATTACKER-SWAPPED-CONTENT\n");
    runGit(attackerDir, "add", ".");
    runGit(attackerDir, "commit", "-q", "-m", "evil");
    writeFileSync(join(attackerDir, "note.txt"), "ATTACKER-SWAPPED-EDITED\n");

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.dispose());

    // Bind root BEFORE the directory swap.
    const rootBefore = await registry.resolve("ws-1");
    expect(Buffer.from(scopedRead(rootBefore, "note.txt").bytes).toString("utf8")).toBe("original-workspace-edited\n");

    // Concurrent swap: move original directory aside and put attacker directory (or symlink) at wsDir.
    renameSync(wsDir, movedDir);
    symlinkSync(attackerDir, wsDir);

    // Subsequent resolve returns the originally held root handle.
    const rootAfter = await registry.resolve("ws-1");
    expect(scopedStat(rootAfter, "note.txt").size).toBe(Buffer.byteLength("original-workspace-edited\n"));
    expect(Buffer.from(scopedRead(rootAfter, "note.txt").bytes).toString("utf8")).toBe("original-workspace-edited\n");

    // files.diff MUST detect isAt mismatch and refuse fail-closed!
    await expect(repoDiffFiles(rootAfter.canonicalRoot, new URLSearchParams(), { scopedRoot: rootAfter }))
      .rejects.toMatchObject({ status: 409, code: "root_moved" });
    await expect(repoDiffFile(rootAfter.canonicalRoot, new URLSearchParams({ path: "note.txt" }), { scopedRoot: rootAfter }))
      .rejects.toMatchObject({ status: 409, code: "root_moved" });
  });

  it("refuses hardlinks inside workspace pointing to stateDir/devices.json or legacy sibling state files", async () => {
    const base = tempDir("ovis-scoped-hardlink-");
    const stateDir = join(base, "state");
    const siblingDir = join(base, "legacy-state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(siblingDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(wsDir);

    const devicesFile = join(stateDir, "devices.json");
    const siblingToken = join(siblingDir, "relay-identity.json");
    writeFileSync(devicesFile, '{"secret":"active"}', { mode: 0o600 });
    writeFileSync(siblingToken, '{"secret":"legacy"}', { mode: 0o600 });

    // Innocent-looking names hardlinked to protected state files.
    linkSync(devicesFile, join(wsDir, "readme.txt"));
    linkSync(siblingToken, join(wsDir, "notes.md"));

    const registry = new ScopedRootRegistry({
      stateDir,
      siblingStateDirs: [siblingDir],
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.dispose());

    const root = await registry.resolve("ws-1");
    for (const linked of ["readme.txt", "notes.md"]) {
      let caught: unknown;
      try {
        scopedRead(root, linked);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ScopedFileError);
      expect((caught as ScopedFileError).status).toBe(403);
      expect((caught as ScopedFileError).code).toBe("state_file_refused");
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
    cleanups.push(() => registry.dispose());

    const root = await registry.resolve("ws-1");
    let caught: unknown;
    try {
      scopedRead(root, "pipe.fifo");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ScopedFileError);
    expect((caught as ScopedFileError).status).toBe(403);
    expect((caught as ScopedFileError).code).toBe("not_a_file");
  });

  it("refuses sensitive credential filenames inside workspace on stat, read, and diff", async () => {
    const base = tempDir("ovis-scoped-secrets-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(join(wsDir, "sub"), { recursive: true });

    initGitRepo(wsDir);
    writeFileSync(join(wsDir, "safe.txt"), "ok\n");
    runGit(wsDir, "add", "safe.txt");
    runGit(wsDir, "commit", "-q", "-m", "initial");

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
      if (rel !== ".git/config") writeFileSync(join(wsDir, rel), "TOP_SECRET=1\n");
    }

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([{ id: "ws-1", folder: wsDir }]),
    });
    cleanups.push(() => registry.dispose());

    const root = await registry.resolve("ws-1");
    for (const rel of sensitive) {
      let caught: unknown;
      try {
        scopedRead(root, rel);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ScopedFileError);
      expect((caught as ScopedFileError).status).toBe(403);
      expect((caught as ScopedFileError).code).toBe("sensitive_file");

      await expect(repoDiffFile(root.canonicalRoot, new URLSearchParams({ path: rel }), { scopedRoot: root }))
        .rejects.toMatchObject({ status: 403, code: "sensitive_file" });
    }

    const list = await repoDiffFiles(root.canonicalRoot, new URLSearchParams(), { scopedRoot: root });
    expect(list.files).toEqual([]);
  });

  it("refuses state and credential folders (or roots containing/inside them) at bind time", async () => {
    const base = tempDir("ovis-scoped-excluded-");
    const stateDir = join(base, "state");
    const stateSub = join(stateDir, "sub");
    const siblingDir = join(base, "legacy-state");
    const homeDir = join(base, "home");
    const sshDir = join(homeDir, ".ssh");
    const awsDir = join(homeDir, ".aws");
    const gnupgDir = join(homeDir, ".gnupg");
    const claudeDir = join(homeDir, ".claude");
    const codexDir = join(homeDir, ".codex");
    for (const dir of [stateDir, stateSub, siblingDir, homeDir, sshDir, awsDir, gnupgDir, claudeDir, codexDir]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }

    const forbidden = [
      ["ws-state", stateDir],
      ["ws-state-sub", stateSub],
      ["ws-sibling", siblingDir],
      ["ws-parent-contains-state", base],
      ["ws-home-contains-creds", homeDir],
      ["ws-ssh", sshDir],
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
    cleanups.push(() => registry.dispose());

    for (const [id] of forbidden) {
      await expect(registry.resolve(id)).rejects.toMatchObject({ status: 403, code: "forbidden_root" });
    }
  });

  it("blocks upward .git discovery via GIT_CEILING_DIRECTORIES and refuses untracked symlinks/hardlinks in scoped diff", async () => {
    const base = tempDir("ovis-scoped-ceiling-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const parentRepo = join(base, "parent-repo");
    const childWs = join(parentRepo, "child-ws");
    const ownRepo = join(base, "own-repo");
    const outsideFile = join(base, "outside.txt");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    mkdirSync(childWs, { recursive: true });
    mkdirSync(ownRepo, { recursive: true });
    writeFileSync(outsideFile, "outside\n");
    writeFileSync(join(stateDir, "devices.json"), '{"devices":[]}', { mode: 0o600 });

    // Parent has .git, childWs does NOT have its own .git.
    initGitRepo(parentRepo);
    writeFileSync(join(childWs, "a.txt"), "hello\n");
    runGit(parentRepo, "add", ".");
    runGit(parentRepo, "commit", "-q", "-m", "parent");

    // Own repo has untracked symlink & hardlink to stateDir/devices.json.
    initGitRepo(ownRepo);
    writeFileSync(join(ownRepo, "base.txt"), "base\n");
    runGit(ownRepo, "add", ".");
    runGit(ownRepo, "commit", "-q", "-m", "init");
    symlinkSync(outsideFile, join(ownRepo, "evil-link.txt"));
    linkSync(join(stateDir, "devices.json"), join(ownRepo, "evil-hardlink.txt"));

    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      snapshot: async () => makeSnapshot([
        { id: "ws-child", folder: childWs },
        { id: "ws-own", folder: ownRepo },
      ]),
    });
    cleanups.push(() => registry.dispose());

    const childRoot = await registry.resolve("ws-child");
    await expect(repoDiffFiles(childRoot.canonicalRoot, new URLSearchParams(), { scopedRoot: childRoot }))
      .rejects.toMatchObject({ status: 409, code: "not_a_repository" });

    const ownRoot = await registry.resolve("ws-own");
    await expect(repoDiffFile(ownRoot.canonicalRoot, new URLSearchParams({ path: "evil-link.txt" }), { scopedRoot: ownRoot }))
      .rejects.toMatchObject({ status: 403, code: "symlink_refused" });
    await expect(repoDiffFile(ownRoot.canonicalRoot, new URLSearchParams({ path: "evil-hardlink.txt" }), { scopedRoot: ownRoot }))
      .rejects.toMatchObject({ status: 403, code: "state_file_refused" });
  });

  it("evicts LRU handles cleanly and evicts vanished workspaces", async () => {
    const base = tempDir("ovis-scoped-lru-");
    const stateDir = join(base, "state");
    const homeDir = join(base, "home");
    const ws1 = join(base, "ws1");
    const ws2 = join(base, "ws2");
    const ws3 = join(base, "ws3");
    for (const dir of [stateDir, homeDir, ws1, ws2, ws3]) mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(ws1, "a.txt"), "1");
    writeFileSync(join(ws2, "a.txt"), "2");
    writeFileSync(join(ws3, "a.txt"), "3");

    let live = [
      { id: "ws-1", folder: ws1 },
      { id: "ws-2", folder: ws2 },
      { id: "ws-3", folder: ws3 },
    ];
    const registry = new ScopedRootRegistry({
      stateDir,
      homeDir,
      maxHandles: 2,
      snapshot: async () => makeSnapshot(live),
    });
    cleanups.push(() => registry.dispose());

    await registry.resolve("ws-1");
    await registry.resolve("ws-2");
    expect(registry.size).toBe(2);
    await registry.resolve("ws-3");
    expect(registry.size).toBe(2);

    live = live.filter((ws) => ws.id !== "ws-2");
    await expect(registry.resolve("ws-2")).rejects.toMatchObject({ status: 404, code: "workspace_not_found" });
    expect(registry.size).toBe(1);

    registry.dispose();
    expect(registry.size).toBe(0);
  });

  it("returns HTTP 501 with structured JSON error on unsupported platforms", async () => {
    const base = tempDir("ovis-scoped-501-");
    const stateDir = join(base, "state");
    const wsDir = join(base, "ws");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(wsDir);
    writeFileSync(join(wsDir, "a.txt"), "hi");

    const snapSpy = spyOn(herdr, "sessionSnapshot").mockResolvedValue(
      makeSnapshot([{ id: "ws-1", folder: wsDir }]) as unknown as Awaited<ReturnType<typeof herdr.sessionSnapshot>>,
    );
    cleanups.push(() => snapSpy.mockRestore());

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
      "/api/workspace/diff/files?workspace_id=ws-1",
    ]) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
      expect(res.status).toBe(501);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = (await res.json()) as ApiError;
      expect(body.error.code).toBe("unsupported_platform");
      expect(body.error.message).toContain("freebsd");
    }
  });

  it("serves scoped HTTP routes to owner and watch devices, enforces headers & cross-site refusal, and proxies only (workspace_id, rel_path) to owning PC", async () => {
    const base = tempDir("ovis-scoped-http-");
    const stateA = join(base, "state-a");
    const stateB = join(base, "state-b");
    const wsA = join(base, "ws-a");
    const wsB = join(base, "ws-b");
    for (const dir of [stateA, stateB, wsA, wsB]) mkdirSync(dir, { mode: 0o700 });

    initGitRepo(wsA);
    writeFileSync(join(wsA, "index.html"), "<script>alert(1)</script>\n");
    runGit(wsA, "add", ".");
    runGit(wsA, "commit", "-q", "-m", "a");
    writeFileSync(join(wsA, "index.html"), "<script>alert(2)</script>\n");

    initGitRepo(wsB);
    writeFileSync(join(wsB, "remote.txt"), "from-pc-b\n");
    runGit(wsB, "add", ".");
    runGit(wsB, "commit", "-q", "-m", "b");
    writeFileSync(join(wsB, "remote.txt"), "from-pc-b-edited\n");

    const storeA = new DeviceStore(stateA);
    const watchToken = storeA.pair(storeA.startPairing().code, "Watcher", "watch")!.token;
    expect(storeA.match(watchToken)).not.toBeNull();
    const watchHeaders = { cookie: `ovis_device=${watchToken}` };
    const ownerHeaders = { authorization: "Bearer tok-a" };

    // PC B runs its own server with its own snapshot (ws-b only).
    const snapSpy = spyOn(herdr, "sessionSnapshot").mockImplementation(async () =>
      makeSnapshot([{ id: "ws-a", folder: wsA }]) as unknown as Awaited<ReturnType<typeof herdr.sessionSnapshot>>,
    );
    cleanups.push(() => snapSpy.mockRestore());

    const serverA = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: stateA,
      token: "tok-a",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
    });
    cleanups.push(() => serverA.stop());

    // Owner and watch device can stat, read, and diff scoped workspace routes.
    for (const headers of [ownerHeaders, watchHeaders]) {
      const statRes = await fetch(`http://127.0.0.1:${serverA.port}/api/fs/scoped/stat?workspace_id=ws-a&rel_path=index.html`, { headers });
      expect(statRes.status).toBe(200);
      const statBody = (await statRes.json()) as ScopedFileStat;
      expect(statBody).toEqual({
        workspaceId: "ws-a",
        relPath: "index.html",
        size: Buffer.byteLength("<script>alert(2)</script>\n"),
        isFile: true,
      });

      const fileRes = await fetch(`http://127.0.0.1:${serverA.port}/api/fs/scoped/file?workspace_id=ws-a&rel_path=index.html&render=1`, { headers });
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get("cache-control")).toBe("no-store");
      expect(fileRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(fileRes.headers.get("content-disposition")).toBe("attachment");
      expect(fileRes.headers.get("x-ovis-truncated")).toBe("0");
      expect(fileRes.headers.get("x-ovis-file-size")).toBe(String(statBody.size));
      expect(await fileRes.text()).toBe("<script>alert(2)</script>\n");

      const diffRes = await fetch(`http://127.0.0.1:${serverA.port}/api/workspace/diff/files?workspace_id=ws-a`, { headers });
      expect(diffRes.status).toBe(200);
      const diffBody = (await diffRes.json()) as RepoDiffFileList;
      expect(diffBody.files.map((f) => f.path)).toEqual(["index.html"]);

      const patchRes = await fetch(`http://127.0.0.1:${serverA.port}/api/workspace/diff/file?workspace_id=ws-a&path=index.html`, { headers });
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as RepoDiffFilePatch;
      expect(patchBody.patch).toContain("+<script>alert(2)</script>");
    }

    // Watch device is STILL refused on legacy arbitrary file/diff routes.
    expect((await fetch(`http://127.0.0.1:${serverA.port}/api/fs/file?path=${encodeURIComponent(join(wsA, "index.html"))}`, { headers: watchHeaders })).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${serverA.port}/api/workspace/diff/files?directory=${encodeURIComponent(wsA)}`, { headers: watchHeaders })).status).toBe(403);

    // Cross-site requests are refused with 403.
    const crossSite = await fetch(`http://127.0.0.1:${serverA.port}/api/fs/scoped/file?workspace_id=ws-a&rel_path=index.html`, {
      headers: { ...ownerHeaders, "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
    expect(((await crossSite.json()) as ApiError).error.code).toBe("cross_site");

    // Machine proxy allowlist includes scoped file routes.
    expect(MACHINE_PROXY_PATH.test("fs/scoped/stat")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("fs/scoped/file")).toBe(true);
    expect(MACHINE_PROXY_PATH.test("fs/scoped/other")).toBe(false);

    // Remote owning-machine forwarding: PC B resolves strictly against PC B's own ScopedRootRegistry.
    const registryB = new ScopedRootRegistry({
      stateDir: stateB,
      ownerServerId: () => "pc-b",
      snapshot: async () => makeSnapshot([{ id: "ws-b", folder: wsB }]),
    });
    cleanups.push(() => registryB.dispose());

    const forwardedQueries: string[] = [];
    const remoteB = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        forwardedQueries.push(`${u.pathname}${u.search}`);
        if (u.pathname === "/api/fs/scoped/stat" || u.pathname === "/api/fs/scoped/file") {
          try {
            const wsId = u.searchParams.get("workspace_id") ?? "";
            const relPath = u.searchParams.get("rel_path") ?? "";
            const root = await registryB.resolve(wsId);
            if (u.pathname.endsWith("/stat")) {
              return Response.json(scopedStat(root, relPath));
            }
            const read = scopedRead(root, relPath);
            return new Response(read.bytes, {
              headers: {
                "content-type": "application/octet-stream",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
                "content-disposition": "attachment",
                "x-ovis-file-size": String(read.size),
                "x-ovis-offset": String(read.offset),
                "x-ovis-truncated": read.truncated ? "1" : "0",
              },
            });
          } catch (err) {
            if (err instanceof ScopedFileError) {
              return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status });
            }
            throw err;
          }
        }
        return new Response("not found", { status: 404 });
      },
    });
    cleanups.push(() => remoteB.stop(true));

    const manager = {
      endpoint: (id: string) => (id === "pc-b" ? { url: `http://127.0.0.1:${remoteB.port}`, token: "bridge-b" } : null),
      trackTerminal: () => () => {},
      ownWindowDrives: () => false,
      list: () => [],
    } as unknown as MachineManager;

    // Valid workspace on PC B succeeds via proxy and preserves scoped file headers.
    const proxiedOk = await handleMachineRequest(
      new Request("http://127.0.0.1/api/machines/pc-b/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt"),
      manager,
      undefined,
      undefined,
      true, // watch/readOnly caller!
    );
    expect(proxiedOk.status).toBe(200);
    expect(await proxiedOk.text()).toBe("from-pc-b-edited\n");
    expect(proxiedOk.headers.get("content-disposition")).toBe("attachment");
    expect(proxiedOk.headers.get("x-ovis-truncated")).toBe("0");
    expect(forwardedQueries.at(-1)).toBe("/api/fs/scoped/file?workspace_id=ws-b&rel_path=remote.txt");

    // Foreign workspace_id (PC A's ws-a) proxied to PC B is refused with 404 by PC B's registry!
    const proxiedForeign = await handleMachineRequest(
      new Request("http://127.0.0.1/api/machines/pc-b/fs/scoped/stat?workspace_id=ws-a&rel_path=index.html"),
      manager,
      undefined,
      undefined,
      true,
    );
    expect(proxiedForeign.status).toBe(404);
    expect(((await proxiedForeign.json()) as ApiError).error.code).toBe("workspace_not_found");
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
    cleanups.push(() => registry.dispose());

    const root = await registry.resolve("ws-1");
    expect(() => openRelativeFromHeld(root, "sub")).toThrow(ScopedFileError);
  });
});
