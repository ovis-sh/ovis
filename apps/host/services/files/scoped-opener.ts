/**
 * Owning-machine, root-bound workspace file opener built directly on `apps/host/platform/held-open.ts`.
 *
 * Each bound workspace root holds an open directory descriptor (`Held`) anchored to the workspace
 * folder resolved from the owning host's live herdr snapshot, excluding Ovis state directories and
 * sensitive user credential directories by both canonical path and `(dev, ino)` identity.
 *
 * All relative reads walk component-by-component through the held root without following symlinks
 * or reparse points, open the leaf with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, and verify file type,
 * root liveness, credential filename rules, and state-file hardlink identity before returning any
 * metadata or bytes.
 */
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import type { ScopedFileStat } from "../../../../packages/protocol/files.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { sessionSnapshot } from "../../herdr/client.ts";
import { heldOpenPlatform, openHeldDirectory, type Held } from "../../platform/held-open.ts";
import { jsonResponse } from "../../platform/http.ts";
import { stateDirNames } from "../../platform/update-state.ts";

export const DEFAULT_MAX_SCOPED_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_SCOPED_ROOT_HANDLES = 64;
const MAX_REL_PATH_BYTES = 4_096;
const MAX_REL_PATH_SEGMENTS = 128;
const READ_CHUNK_BYTES = 64 * 1024;
const STATE_WALK_MAX_DEPTH = 4;
const STATE_WALK_MAX_ENTRIES = 4_096;

export interface ScopedWorkspaceSnapshot {
  readonly workspaces: readonly {
    readonly workspace_id: string;
    readonly worktree?: { readonly checkout_path?: string | null } | null;
  }[];
  readonly tabs: readonly {
    readonly tab_id: string;
    readonly workspace_id: string;
    readonly number: number;
  }[];
  readonly panes: readonly {
    readonly tab_id: string;
    readonly cwd?: string | null;
  }[];
}

export class ScopedFileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ScopedFileError";
  }
}

export function scopedFileErrorResponse(error: ScopedFileError): Response {
  return jsonResponse({ error: { code: error.code, message: error.message } }, error.status, {
    "cache-control": "no-store",
  });
}

export function assertSupportedScopedPlatform(platform: NodeJS.Platform): void {
  if (!heldOpenPlatform(platform)) {
    throw new ScopedFileError(
      501,
      "unsupported_platform",
      `Scoped workspace file access requires OS handle-relative file opening, which is not supported on this platform (${platform}).`,
    );
  }
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates a workspace-relative file path strictly: non-empty, forward-slash separated, no leading
 * slash or backslash, no `.` or `..` segments, no NUL or control characters, no Windows drive
 * prefix (`C:`), and no NTFS alternate data stream (`:`).
 */
export function validateRelativePath(relPath: string): string[] {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new ScopedFileError(400, "invalid_path", "rel_path must be a non-empty relative path inside the workspace.");
  }
  if (Buffer.byteLength(relPath) > MAX_REL_PATH_BYTES) {
    throw new ScopedFileError(400, "invalid_path", "rel_path exceeds the maximum allowed length.");
  }
  if (hasControlChar(relPath) || relPath.startsWith("/") || relPath.startsWith("\\") || relPath.includes("\\") || relPath.includes(":")) {
    throw new ScopedFileError(400, "invalid_path", "rel_path must be a relative path without leading slashes, backslashes, colons, or control characters.");
  }
  const segments = relPath.split("/");
  if (segments.length > MAX_REL_PATH_SEGMENTS) {
    throw new ScopedFileError(400, "invalid_path", "rel_path has too many path segments.");
  }
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new ScopedFileError(400, "invalid_path", "rel_path must not contain empty, '.', or '..' segments.");
    }
  }
  return segments;
}

/**
 * Returns true if the walked relative path names a sensitive credential or configuration file
 * (`.env`, `.env.*`, `*.key`, `devices.json`, or `.git/config`).
 */
export function isDeniedRelativePath(segments: readonly string[]): boolean {
  for (let i = 0; i < segments.length; i += 1) {
    const lower = segments[i]!.toLowerCase();
    if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".key") || lower === "devices.json") {
      return true;
    }
    if (lower === ".git" && segments[i + 1]?.toLowerCase() === "config") {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a workspace's folder from the owning host's live snapshot: its worktree checkout when
 * present, otherwise the first tab's first pane with a non-empty working directory.
 */
export function workspaceRootFolder(snapshot: ScopedWorkspaceSnapshot, workspaceId: string): string | null {
  const workspace = snapshot.workspaces.find((entry) => entry.workspace_id === workspaceId);
  if (!workspace) return null;
  if (workspace.worktree?.checkout_path) return workspace.worktree.checkout_path;
  const tabs = snapshot.tabs.filter((tab) => tab.workspace_id === workspaceId).sort((a, b) => a.number - b.number);
  for (const tab of tabs) {
    const pane = snapshot.panes.find((entry) => entry.tab_id === tab.tab_id && typeof entry.cwd === "string" && entry.cwd !== "");
    if (pane?.cwd) return pane.cwd;
  }
  return null;
}

function normalizeForCompare(path: string, platform: NodeJS.Platform): string {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  return platform === "win32" ? trimmed.replaceAll("/", "\\").toLowerCase() : trimmed;
}

function sameOrInside(candidate: string, ancestor: string, platform: NodeJS.Platform): boolean {
  const a = normalizeForCompare(candidate, platform);
  const b = normalizeForCompare(ancestor, platform);
  if (a === b) return true;
  const separator = platform === "win32" ? "\\" : "/";
  const prefix = b.endsWith(separator) ? b : `${b}${separator}`;
  return a.startsWith(prefix);
}

/** Canonicalizes a path if it exists, otherwise canonicalizes its nearest existing ancestor. */
function canonicalizeExistingOrNearest(path: string): string {
  const absolute = resolve(path);
  const tail: string[] = [];
  let cursor = absolute;
  for (;;) {
    try {
      const real = realpathSync(cursor);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) return absolute;
      tail.push(cursor.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      cursor = parent;
    }
  }
}

function heldDirectoryIdentity(dirPath: string): string | null {
  let held: Held | null = null;
  try {
    held = openHeldDirectory(realpathSync(dirPath));
    return held.stat().identity;
  } catch {
    return null;
  } finally {
    held?.close();
  }
}

function ancestorIdentities(dirPath: string): Set<string> {
  const ids = new Set<string>();
  let cursor = resolve(dirPath);
  for (;;) {
    const id = heldDirectoryIdentity(cursor);
    if (id !== null) ids.add(id);
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return ids;
}

function isUnlinkedHeldPath(heldPath: string | null, platform: NodeJS.Platform): boolean {
  if (heldPath === null) return true;
  return platform === "linux" && heldPath.endsWith(" (deleted)");
}

function isForbiddenRoot(
  rootHeld: Held,
  heldPath: string,
  excludedDirs: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  const rootId = rootHeld.stat().identity;
  const rootAncestors = ancestorIdentities(heldPath);
  rootAncestors.add(rootId);

  for (const rawExcluded of excludedDirs) {
    if (!rawExcluded) continue;
    const excludedCanonical = canonicalizeExistingOrNearest(rawExcluded);
    // Path-based containment check (both directions: root is/inside excluded OR root contains excluded).
    if (sameOrInside(heldPath, excludedCanonical, platform) || sameOrInside(excludedCanonical, heldPath, platform)) {
      return true;
    }
    // Identity-based `(dev, ino)` check on existing excluded directories and their ancestors.
    const excludedId = heldDirectoryIdentity(rawExcluded);
    if (excludedId !== null) {
      if (rootAncestors.has(excludedId)) return true;
      const excludedAncestors = ancestorIdentities(excludedCanonical);
      if (excludedAncestors.has(rootId)) return true;
    }
  }
  return false;
}

function collectStateFileIdentities(stateDirs: readonly string[], platform: NodeJS.Platform): Set<string> {
  const ids = new Set<string>();
  let seen = 0;

  const walkPosix = (dir: string, depth: number): void => {
    if (depth > STATE_WALK_MAX_DEPTH || seen >= STATE_WALK_MAX_ENTRIES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= STATE_WALK_MAX_ENTRIES) return;
      seen += 1;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walkPosix(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = lstatSync(full, { bigint: true });
          if (st.isFile()) ids.add(`${st.dev}:${st.ino}`);
        } catch {
          // ignore unreadable or vanished entry
        }
      }
    }
  };

  const walkWindows = (dirHeld: Held, dirPath: string, depth: number): void => {
    if (depth > STATE_WALK_MAX_DEPTH || seen >= STATE_WALK_MAX_ENTRIES) return;
    let entries;
    try {
      entries = readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= STATE_WALK_MAX_ENTRIES) return;
      seen += 1;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        let child: Held | null = null;
        try {
          child = dirHeld.open(entry.name, "directory");
          walkWindows(child, join(dirPath, entry.name), depth + 1);
        } catch {
          // ignore reparse points or unreadable dirs
        } finally {
          child?.close();
        }
      } else if (entry.isFile()) {
        let child: Held | null = null;
        try {
          child = dirHeld.open(entry.name, "file");
          const st = child.stat();
          if (st.file) ids.add(st.identity);
        } catch {
          // ignore unreadable or vanished entry
        } finally {
          child?.close();
        }
      }
    }
  };

  for (const stateDir of stateDirs) {
    if (!stateDir) continue;
    let realState: string;
    try {
      realState = realpathSync(stateDir);
    } catch {
      continue;
    }
    if (platform === "win32") {
      let held: Held | null = null;
      try {
        held = openHeldDirectory(realState);
        walkWindows(held, realState, 0);
      } catch {
        // ignore missing or non-directory state dir
      } finally {
        held?.close();
      }
    } else {
      walkPosix(realState, 0);
    }
  }
  return ids;
}

export interface BoundScopedRoot {
  readonly ownerServerId: string;
  readonly workspaceId: string;
  readonly declaredFolder: string;
  readonly canonicalRoot: string;
  readonly held: Held;
  readonly identity: string;
  readonly stateDirs: readonly string[];
  readonly excludedDirs: readonly string[];
  readonly platform: NodeJS.Platform;
}

export interface ScopedRootRegistryOptions {
  readonly stateDir: string;
  readonly siblingStateDirs?: readonly (string | null | undefined)[];
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly ownerServerId?: () => string;
  readonly platform?: NodeJS.Platform;
  readonly snapshot?: () => Promise<ScopedWorkspaceSnapshot>;
  readonly maxHandles?: number;
}

/**
 * Owning-host registry of bound workspace roots keyed by `(ownerServerId, workspaceId)`.
 * Keeps open `Held` directory descriptors in a bounded LRU pool so concurrent swaps at or above
 * the workspace root cannot redirect relative file opens to another directory.
 */
export class ScopedRootRegistry {
  private readonly entries = new Map<string, BoundScopedRoot>();
  private readonly stateDirs: readonly string[];
  private readonly excludedDirs: readonly string[];
  private readonly ownerServerId: () => string;
  private readonly platform: NodeJS.Platform;
  private readonly snapshot: () => Promise<ScopedWorkspaceSnapshot>;
  private readonly maxHandles: number;

  constructor(options: ScopedRootRegistryOptions) {
    this.platform = options.platform ?? process.platform;
    this.ownerServerId = options.ownerServerId ?? (() => "local");
    this.snapshot = options.snapshot ?? (() => sessionSnapshot());
    this.maxHandles = Math.max(1, options.maxHandles ?? MAX_SCOPED_ROOT_HANDLES);

    const env = options.env ?? process.env;
    const home = options.homeDir ?? userHome();
    const defaults = stateDirNames(env);
    const stateSet = new Set<string>([options.stateDir, defaults.legacy, defaults.next]);
    for (const extra of options.siblingStateDirs ?? []) {
      if (extra) stateSet.add(extra);
    }
    this.stateDirs = [...stateSet];

    const credentialDirs = [
      join(home, ".ssh"),
      join(home, ".aws"),
      join(home, ".gnupg"),
      join(home, ".claude"),
      join(home, ".codex"),
    ];
    this.excludedDirs = [...new Set([...this.stateDirs, ...credentialDirs])];
  }

  get size(): number {
    return this.entries.size;
  }

  async resolve(workspaceId: string): Promise<BoundScopedRoot> {
    assertSupportedScopedPlatform(this.platform);
    const trimmed = workspaceId.trim();
    if (trimmed === "") {
      throw new ScopedFileError(400, "missing_workspace_id", "workspace_id is required.");
    }

    const owner = this.ownerServerId();
    const key = `${owner}:${trimmed}`;
    const snap = await this.snapshot();
    const exists = snap.workspaces.some((ws) => ws.workspace_id === trimmed);
    if (!exists) {
      this.evictKey(key);
      throw new ScopedFileError(404, "workspace_not_found", "No such workspace on this host.");
    }

    const declaredFolder = workspaceRootFolder(snap, trimmed);
    if (declaredFolder === null) {
      this.evictKey(key);
      throw new ScopedFileError(409, "no_folder", "The workspace has no bound folder.");
    }

    const cached = this.entries.get(key);
    if (cached !== undefined) {
      if (cached.declaredFolder === declaredFolder) {
        const livePath = cached.held.path();
        if (isUnlinkedHeldPath(livePath, this.platform)) {
          this.evictKey(key);
          throw new ScopedFileError(409, "root_unavailable", "The workspace root is no longer available.");
        }
        // Refresh LRU recency.
        this.entries.delete(key);
        this.entries.set(key, cached);
        return cached;
      }
      this.evictKey(key);
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(declaredFolder);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        throw new ScopedFileError(403, "permission_denied", "Workspace folder is not accessible.");
      }
      throw new ScopedFileError(404, "root_not_found", "Workspace folder does not exist.");
    }

    let rootHeld: Held;
    try {
      rootHeld = openHeldDirectory(canonicalRoot);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ELOOP") {
        throw new ScopedFileError(403, "symlink_refused", "Workspace root cannot be a symbolic link.");
      }
      if (code === "EACCES" || code === "EPERM") {
        throw new ScopedFileError(403, "permission_denied", "Workspace folder is not accessible.");
      }
      throw new ScopedFileError(404, "root_not_found", "Workspace folder could not be opened as a directory.");
    }

    try {
      const heldPath = rootHeld.path();
      if (isUnlinkedHeldPath(heldPath, this.platform) || !rootHeld.isAt(canonicalRoot)) {
        throw new ScopedFileError(403, "root_moved", "Workspace root changed while binding.");
      }
      if (isForbiddenRoot(rootHeld, heldPath!, this.excludedDirs, this.platform)) {
        throw new ScopedFileError(
          403,
          "forbidden_root",
          "Workspace root overlaps a protected Ovis state or credential directory.",
        );
      }

      const identity = rootHeld.stat().identity;
      const entry: BoundScopedRoot = {
        ownerServerId: owner,
        workspaceId: trimmed,
        declaredFolder,
        canonicalRoot,
        held: rootHeld,
        identity,
        stateDirs: this.stateDirs,
        excludedDirs: this.excludedDirs,
        platform: this.platform,
      };

      while (this.entries.size >= this.maxHandles) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        this.evictKey(oldestKey);
      }
      this.entries.set(key, entry);
      return entry;
    } catch (error) {
      rootHeld.close();
      throw error;
    }
  }

  evict(workspaceId: string): void {
    const suffix = `:${workspaceId}`;
    for (const key of [...this.entries.keys()]) {
      if (key.endsWith(suffix)) this.evictKey(key);
    }
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) {
      this.evictKey(key);
    }
  }

  dispose(): void {
    this.clear();
  }

  private evictKey(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    try {
      existing.held.close();
    } catch {
      // ignore double-close errors during eviction
    }
  }
}

function classifyOpenError(error: unknown, parent: Held, segment: string, isLeaf: boolean): ScopedFileError {
  const err = error as NodeJS.ErrnoException | undefined;
  const code = err?.code;
  const message = err?.message ?? String(error);
  if (code === "ELOOP") {
    return new ScopedFileError(403, "symlink_refused", "Symbolic links cannot be traversed in scoped workspace reads.");
  }
  if (code === "EISDIR") {
    return new ScopedFileError(403, "not_a_file", "Target path is a directory, not a regular file.");
  }
  if (code === "EACCES" || code === "EPERM") {
    return new ScopedFileError(403, "permission_denied", "Permission denied opening workspace file.");
  }
  if (code === "ENOENT" || code === "ENOTDIR") {
    return new ScopedFileError(404, "not_found", "File not found in workspace.");
  }
  if (/0xc0000034|0xc000003a/i.test(message)) {
    return new ScopedFileError(404, "not_found", "File not found in workspace.");
  }
  if (/not a plain entry/i.test(message)) {
    return new ScopedFileError(403, "symlink_refused", "Reparse points and non-regular entries are refused.");
  }
  // On macOS, DarwinHeld.open throws `openat refused <name>` without errno. The open has already
  // been rejected; inspecting the refused entry with lstatSync only chooses the HTTP status code.
  const parentPath = parent.path();
  if (parentPath !== null) {
    try {
      const st = lstatSync(join(parentPath, segment), { throwIfNoEntry: false });
      if (st === undefined) {
        return new ScopedFileError(404, "not_found", "File not found in workspace.");
      }
      if (st.isSymbolicLink()) {
        return new ScopedFileError(403, "symlink_refused", "Symbolic links cannot be traversed in scoped workspace reads.");
      }
      if (isLeaf && st.isDirectory()) {
        return new ScopedFileError(403, "not_a_file", "Target path is a directory, not a regular file.");
      }
    } catch {
      // fall through to generic refusal
    }
  }
  return new ScopedFileError(403, "open_refused", "Target path could not be opened safely inside workspace.");
}

export interface OpenedScopedFile {
  readonly leaf: Held;
  readonly stat: { readonly identity: string; readonly file: boolean; readonly size: number };
  readonly segments: readonly string[];
}

/**
 * Walks `relPath` component-by-component relative to `root.held` (`O_DIRECTORY | O_NOFOLLOW` for
 * directories, `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` for the leaf), closing every intermediate
 * handle immediately and enforcing all post-open descriptor checks before returning `leaf`.
 * Caller MUST close `leaf` in a `finally` block.
 */
export function openRelativeFromHeld(root: BoundScopedRoot, relPath: string): OpenedScopedFile {
  assertSupportedScopedPlatform(root.platform);
  const segments = validateRelativePath(relPath);
  if (isDeniedRelativePath(segments)) {
    throw new ScopedFileError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
  }

  let cur: Held = root.held;
  let leaf: Held | null = null;
  try {
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      let next: Held;
      try {
        next = cur.open(seg, "directory");
      } catch (error) {
        throw classifyOpenError(error, cur, seg, false);
      }
      if (cur !== root.held) cur.close();
      cur = next;
    }

    const last = segments[segments.length - 1]!;
    try {
      leaf = cur.open(last, "file");
    } catch (error) {
      throw classifyOpenError(error, cur, last, true);
    }
  } finally {
    if (cur !== root.held) {
      try {
        cur.close();
      } catch {
        // ignore close error on intermediate handle
      }
    }
  }

  try {
    const leafStat = leaf.stat();
    if (!leafStat.file) {
      throw new ScopedFileError(403, "not_a_file", "Target path is not a regular file.");
    }
    const rootPath = root.held.path();
    if (isUnlinkedHeldPath(rootPath, root.platform)) {
      throw new ScopedFileError(409, "root_unavailable", "The workspace root is no longer available.");
    }

    const stateIdentities = collectStateFileIdentities(root.stateDirs, root.platform);
    if (stateIdentities.has(leafStat.identity)) {
      throw new ScopedFileError(403, "state_file_refused", "Target file matches a protected Ovis state file.");
    }

    const leafPath = leaf.path();
    if (leafPath !== null) {
      for (const excluded of root.excludedDirs) {
        if (!excluded) continue;
        const excludedCanonical = canonicalizeExistingOrNearest(excluded);
        if (sameOrInside(leafPath, excludedCanonical, root.platform)) {
          throw new ScopedFileError(403, "forbidden_root", "Target file lies inside a protected state or credential directory.");
        }
      }
    }

    return { leaf, stat: leafStat, segments };
  } catch (error) {
    try {
      leaf.close();
    } catch {
      // ignore close error on refusal
    }
    throw error;
  }
}

export function scopedStat(root: BoundScopedRoot, relPath: string): ScopedFileStat {
  const { leaf, stat, segments } = openRelativeFromHeld(root, relPath);
  try {
    return {
      workspaceId: root.workspaceId,
      relPath: segments.join("/"),
      size: stat.size,
      isFile: stat.file,
    };
  } finally {
    leaf.close();
  }
}

export interface ScopedReadOptions {
  readonly offset?: number | undefined;
  readonly maxBytes?: number | undefined;
}

export interface ScopedReadResult {
  readonly workspaceId: string;
  readonly relPath: string;
  readonly size: number;
  readonly offset: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly truncated: boolean;
}

export function scopedRead(root: BoundScopedRoot, relPath: string, options: ScopedReadOptions = {}): ScopedReadResult {
  const offset = options.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ScopedFileError(400, "invalid_offset", "offset must be a non-negative integer.");
  }
  const requestedMax = options.maxBytes ?? DEFAULT_MAX_SCOPED_FILE_BYTES;
  if (!Number.isSafeInteger(requestedMax) || requestedMax < 1) {
    throw new ScopedFileError(400, "invalid_max_bytes", "max_bytes must be a positive integer.");
  }
  const limit = Math.min(requestedMax, DEFAULT_MAX_SCOPED_FILE_BYTES);

  const { leaf, stat, segments } = openRelativeFromHeld(root, relPath);
  try {
    const normalizedRel = segments.join("/");
    if (offset >= stat.size) {
      return {
        workspaceId: root.workspaceId,
        relPath: normalizedRel,
        size: stat.size,
        offset,
        bytes: new Uint8Array(0),
        truncated: false,
      };
    }

    const toReadTotal = Math.min(limit, stat.size - offset);
    const out = Buffer.allocUnsafe(toReadTotal);
    let totalRead = 0;
    while (totalRead < toReadTotal) {
      const chunk = Math.min(READ_CHUNK_BYTES, toReadTotal - totalRead);
      const got = leaf.read(out, totalRead, chunk, offset + totalRead);
      if (got <= 0) break;
      totalRead += got;
    }

    let truncated = offset + totalRead < stat.size;
    if (!truncated && totalRead === limit) {
      const probe = Buffer.allocUnsafe(1);
      if (leaf.read(probe, 0, 1, offset + totalRead) > 0) {
        truncated = true;
      }
    }

    const bytes = new Uint8Array(new ArrayBuffer(totalRead));
    bytes.set(out.subarray(0, totalRead));
    return {
      workspaceId: root.workspaceId,
      relPath: normalizedRel,
      size: stat.size,
      offset,
      bytes,
      truncated,
    };
  } finally {
    leaf.close();
  }
}

/**
 * Verifies that `root.held` is still live and still located at `root.canonicalRoot` with no
 * concurrent rename or symlink swap at or above the workspace root.
 */
export function assertHeldRootAt(root: BoundScopedRoot): string {
  assertSupportedScopedPlatform(root.platform);
  const currentPath = root.held.path();
  if (isUnlinkedHeldPath(currentPath, root.platform) || !root.held.isAt(root.canonicalRoot)) {
    throw new ScopedFileError(409, "root_moved", "The workspace root moved or was replaced; refusing operation.");
  }
  return root.canonicalRoot;
}
