/**
 * Owning-machine, root-bound workspace file opener built directly on `apps/host/platform/held-open.ts`.
 *
 * Each bound workspace root holds an open directory descriptor (`Held`) anchored to the workspace
 * folder resolved for that single `workspace_id` without spawning `git`, excluding Ovis state
 * directories and sensitive user credential directories by both canonical path and `(dev, ino)`
 * ancestor identity.
 *
 * All relative reads walk component-by-component through the held root without following symlinks
 * or reparse points, open the leaf with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, and enforce:
 * - Single-link invariant (`leafStat.links > 1` refused `403`): closes hardlink escapes across all
 *   protected folders by construction.
 * - Same-device AND same-mount invariants (`entryStat.device !== rootStat.device` refused `403`,
 *   `entryStat.mountId === null || entryStat.mountId !== rootStat.mountId` refused `403`) on every
 *   intermediate directory and the leaf file: blocks crossing filesystem and bind-mount boundaries.
 * - Bind-mount root source verification on Linux via `/proc/self/mountinfo` (fail closed if the
 *   source cannot be proven outside protected directories); macOS verifies mount identity via
 *   `fstatfs` (`f_fsid` + `f_mntonname`), and Windows via `GetVolumePathNameW` + volume serial.
 * - Real canonical long-name path verification on every opened intermediate directory and leaf
 *   (fail closed if `path()` is unavailable), closing Windows 8.3 short-name aliases.
 * - Fail-closed state-folder `(dev, ino)` identity guard as defense-in-depth.
 * - Reference-counted root handle leases (`acquire` / `release`) so an in-use descriptor is never
 *   closed by LRU eviction, workspace close, or server stop.
 */
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";

import type { ScopedFileStat } from "../../../../packages/protocol/files.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { workspaceFolder } from "../../herdr/client.ts";
import { heldOpenPlatform, openHeldDirectory, type Held, type HeldStat } from "../../platform/held-open.ts";
import { jsonResponse } from "../../platform/http.ts";
import { stateDirNames } from "../../platform/update-state.ts";
import { ownerAccess, type Access } from "../access/access.ts";

export const DEFAULT_MAX_SCOPED_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_SCOPED_ROOT_HANDLES = 64;
const MAX_REL_PATH_BYTES = 4_096;
const MAX_REL_PATH_SEGMENTS = 128;
const READ_CHUNK_BYTES = 64 * 1024;
const DEFAULT_STATE_WALK_MAX_ENTRIES = 16_384;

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

/**
 * Who may call scoped workspace file routes (`/api/fs/scoped/{stat,file}` and relayed
 * `/api/machines/:id/fs/scoped/{stat,file}`):
 * - The owner (`ownerAccess`: local owner, token, Tailscale owner, paired `drive` device direct
 *   or over Relay), OR
 * - A registered paired `watch` device, whether direct (`via === "device"`) or over Relay
 *   (`via === "relay"`): requires a non-provisional `access.device`.
 *
 * Explicitly refuses temporary/unpaired relay sessions (`access.device === undefined` or
 * `provisional === true`), open LAN visitors (`via === "open"`), and Portal visitors
 * (`via === "portal"`, whether `watch` or `drive`). A connection server reaching this PC's own
 * local scoped route with its bridge token has already verified its caller
 * (`bridgeAuthorized && !proxied`).
 */
export function scopedFileAccessAllowed(access: Access, bridgeAuthorized = false, proxied = false): boolean {
  if (ownerAccess(access)) return true;
  if (
    access.level === "full" &&
    access.role === "watch" &&
    (access.via === "device" || access.via === "relay") &&
    access.device !== undefined &&
    access.device.provisional !== true
  ) {
    return true;
  }
  return bridgeAuthorized && !proxied;
}

export type ScopedFileRouteKind = "stat" | "file";

const SCOPED_STAT_PARAMS = new Set(["workspace_id", "rel_path"]);
const SCOPED_FILE_PARAMS = new Set(["workspace_id", "rel_path", "offset", "max_bytes"]);

export interface ParsedScopedFileQuery {
  readonly workspaceId: string;
  readonly relPath: string;
  readonly offset?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly forwarded: URLSearchParams;
}

/**
 * Strictly validates scoped file query parameters against an exact allowlist (rejecting any
 * unexpected or duplicate parameter with `400 invalid_query`) and constructs a fresh
 * `URLSearchParams` containing only the allowlisted opaque fields.
 */
export function parseScopedFileQuery(
  kind: ScopedFileRouteKind,
  searchParams: URLSearchParams,
): ParsedScopedFileQuery {
  const allowed = kind === "stat" ? SCOPED_STAT_PARAMS : SCOPED_FILE_PARAMS;
  const seen = new Set<string>();
  for (const [key] of searchParams.entries()) {
    if (!allowed.has(key)) {
      throw new ScopedFileError(400, "invalid_query", `Unexpected query parameter: ${key}.`);
    }
    if (seen.has(key)) {
      throw new ScopedFileError(400, "invalid_query", `Duplicate query parameter: ${key}.`);
    }
    seen.add(key);
  }

  const workspaceId = (searchParams.get("workspace_id") ?? "").trim();
  if (workspaceId === "") {
    throw new ScopedFileError(400, "missing_workspace_id", "workspace_id is required.");
  }
  const relPath = searchParams.get("rel_path") ?? "";
  validateRelativePath(relPath);

  const forwarded = new URLSearchParams();
  forwarded.set("workspace_id", workspaceId);
  forwarded.set("rel_path", relPath);

  let offset: number | undefined;
  let maxBytes: number | undefined;
  if (kind === "file") {
    const rawOffset = searchParams.get("offset");
    if (rawOffset !== null && rawOffset !== "") {
      if (!/^\d+$/.test(rawOffset)) {
        throw new ScopedFileError(400, "invalid_offset", "offset must be an integer >= 0.");
      }
      const parsed = Number(rawOffset);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw new ScopedFileError(400, "invalid_offset", "offset must be an integer >= 0.");
      }
      offset = parsed;
      forwarded.set("offset", String(parsed));
    }
    const rawMaxBytes = searchParams.get("max_bytes");
    if (rawMaxBytes !== null && rawMaxBytes !== "") {
      if (!/^\d+$/.test(rawMaxBytes)) {
        throw new ScopedFileError(400, "invalid_max_bytes", "max_bytes must be an integer >= 1.");
      }
      const parsed = Number(rawMaxBytes);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw new ScopedFileError(400, "invalid_max_bytes", "max_bytes must be an integer >= 1.");
      }
      maxBytes = parsed;
      forwarded.set("max_bytes", String(parsed));
    }
  }

  return { workspaceId, relPath, offset, maxBytes, forwarded };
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

function isNotFoundError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return true;
  const message = err?.message ?? "";
  return /ENOENT|ENOTDIR|no such file|cannot find the (file|path)|0xc0000034|0xc000003a|0xc0000056/i.test(message);
}

function isUnfollowableSymlinkError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  return err?.code === "ELOOP";
}

interface LinuxMountInfoEntry {
  readonly mountId: string;
  readonly majorMinor: string;
  readonly mountRoot: string;
  readonly mountPoint: string;
}

/** Unescapes octal sequences (`\040`, `\011`, `\012`, `\134`) from Linux `/proc/self/mountinfo`. */
function unescapeMountInfoPath(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
}

function parseLinuxMountInfo(text: string): LinuxMountInfoEntry[] {
  const entries: LinuxMountInfoEntry[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const fields = line.split(" ");
    if (fields.length < 7) continue;
    const mountId = fields[0]!;
    const majorMinor = fields[2]!;
    const mountRoot = unescapeMountInfoPath(fields[3]!);
    const mountPoint = unescapeMountInfoPath(fields[4]!);
    if (!/^\d+$/.test(mountId) || !/^\d+:\d+$/.test(majorMinor)) continue;
    entries.push({ mountId, majorMinor, mountRoot, mountPoint });
  }
  return entries;
}

/**
 * Extracts the real canonical relative path segments of `openedPath` strictly under `rootRealPath`.
 * Returns `null` if either path is unlinked, if `openedPath` is not strictly under `rootRealPath`,
 * or if any resulting segment is empty, `.`, or `..`.
 */
function relativeSegmentsUnderRoot(
  openedPath: string,
  rootRealPath: string,
  platform: NodeJS.Platform,
): string[] | null {
  if (isUnlinkedHeldPath(openedPath, platform) || isUnlinkedHeldPath(rootRealPath, platform)) {
    return null;
  }
  const sepChar = platform === "win32" ? "\\" : "/";
  const cleanRoot = platform === "win32" ? rootRealPath.replaceAll("/", "\\") : rootRealPath;
  const cleanOpened = platform === "win32" ? openedPath.replaceAll("/", "\\") : openedPath;
  const rootBase = cleanRoot.length > 1 ? cleanRoot.replace(/[\\/]+$/, "") : cleanRoot;
  const prefix = rootBase.endsWith(sepChar) ? rootBase : `${rootBase}${sepChar}`;
  const cmpOpened = platform === "win32" ? cleanOpened.toLowerCase() : cleanOpened;
  const cmpPrefix = platform === "win32" ? prefix.toLowerCase() : prefix;
  if (!cmpOpened.startsWith(cmpPrefix) || cleanOpened.length <= prefix.length) {
    return null;
  }
  let rel = cleanOpened.slice(prefix.length);
  if (rel.endsWith(sepChar)) {
    rel = rel.slice(0, -1);
  }
  if (rel.length === 0) return null;
  const parts = rel.split(sepChar);
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return null;
  }
  return parts;
}

/**
 * Verifies a workspace root's own mount at bind time.
 * - All platforms require `rootStat.mountId !== null` (fail closed `403 mount_unverifiable`).
 * - Linux additionally reads `/proc/self/mountinfo` to detect subtree bind mounts (`mountRoot !== "/"`):
 *   when the root sits on a subtree bind mount, it reconstructs the true underlying source path via
 *   the unambiguous root mount (`field3 === "/"` with the same `major:minor`) and runs
 *   `isForbiddenRoot` on that source path, failing closed (`403 bind_mount_refused`) if the source
 *   overlaps any protected directory or cannot be unambiguously proven.
 * - macOS uses `fstatfs` (`f_fsid` + `f_mntonname`) and Windows uses `GetVolumePathNameW` + volume
 *   serial (neither supports Linux-style arbitrary subtree bind mounts inside a single filesystem).
 */
function verifyRootMountAtBind(
  rootStat: HeldStat,
  heldPath: string,
  excludedDirs: readonly string[],
  platform: NodeJS.Platform,
  readMountInfo: () => string,
): void {
  if (rootStat.mountId === null) {
    throw new ScopedFileError(403, "mount_unverifiable", "Workspace root mount identity could not be verified.");
  }
  if (platform !== "linux") return;

  let mountInfoText: string;
  try {
    mountInfoText = readMountInfo();
  } catch {
    throw new ScopedFileError(403, "mount_unverifiable", "Linux mount table could not be read to verify workspace root.");
  }

  const entries = parseLinuxMountInfo(mountInfoText);
  const entry = entries.find((candidate) => candidate.mountId === rootStat.mountId);
  if (!entry) {
    throw new ScopedFileError(403, "mount_unverifiable", "Workspace root mount entry was not found in mountinfo.");
  }

  if (entry.mountRoot === "/") {
    return;
  }

  // Subtree bind mount: reconstruct the underlying source path via the unambiguous `/` mount on the same major:minor.
  if (!sameOrInside(heldPath, entry.mountPoint, "linux")) {
    throw new ScopedFileError(403, "bind_mount_refused", "Bind-mounted workspace root does not match its mount point.");
  }
  const rootMounts = entries.filter(
    (candidate) => candidate.majorMinor === entry.majorMinor && candidate.mountRoot === "/",
  );
  const uniqueRootMountPoints = [...new Set(rootMounts.map((candidate) => candidate.mountPoint))];
  if (uniqueRootMountPoints.length !== 1) {
    throw new ScopedFileError(
      403,
      "bind_mount_refused",
      "Bind-mounted workspace root source could not be unambiguously verified.",
    );
  }
  const relUnderMount = posix.relative(entry.mountPoint, heldPath);
  if (relUnderMount.startsWith("..") || relUnderMount.startsWith("/")) {
    throw new ScopedFileError(403, "bind_mount_refused", "Bind-mounted workspace root relative path could not be verified.");
  }
  const sourcePath = posix.join(uniqueRootMountPoints[0]!, entry.mountRoot, relUnderMount);
  if (isForbiddenRoot(rootStat, sourcePath, sourcePath, excludedDirs, platform)) {
    throw new ScopedFileError(
      403,
      "bind_mount_refused",
      "Bind-mounted workspace root source overlaps a protected state or credential directory.",
    );
  }
}

/**
 * Returns the `(dev, ino)` / `(volumeSerial, fileIndex)` identity of an existing directory, or
 * `null` when it does not exist. On POSIX `statSync` works even on execute-only (`0o111`) ancestors
 * where `open(O_RDONLY)` would fail with `EACCES`.
 */
function directoryIdentity(dirPath: string, platform: NodeJS.Platform): string | null {
  if (platform === "win32") {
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
  try {
    const st = statSync(dirPath, { bigint: true });
    return st.isDirectory() ? `${st.dev}:${st.ino}` : null;
  } catch {
    return null;
  }
}

function ancestorChain(dirPath: string, platform: NodeJS.Platform): { paths: string[]; identities: Set<string> } {
  const paths: string[] = [];
  const identities = new Set<string>();
  let cursor = canonicalizeExistingOrNearest(dirPath);
  for (;;) {
    paths.push(cursor);
    const id = directoryIdentity(cursor, platform);
    if (id !== null) identities.add(id);
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return { paths, identities };
}

function isUnlinkedHeldPath(heldPath: string | null, platform: NodeJS.Platform): boolean {
  if (heldPath === null) return true;
  return platform === "linux" && heldPath.endsWith(" (deleted)");
}

/**
 * Checks whether a candidate workspace root is, sits inside, or contains any protected state or
 * credential directory. Walks EVERY ancestor of `canonicalRoot` (and `heldPath`) up to the
 * filesystem root, comparing BOTH canonical paths AND `(dev, ino)` identities in both directions so
 * a protected folder's subfolder reached via any symlink or alias is refused at bind time.
 */
function isForbiddenRoot(
  rootStat: HeldStat,
  canonicalRoot: string,
  heldPath: string,
  excludedDirs: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  const rootId = rootStat.identity;
  const canonicalChain = ancestorChain(canonicalRoot, platform);
  const rootAncestorIds = new Set<string>(canonicalChain.identities);
  const rootAncestorPaths = new Set<string>(canonicalChain.paths.map((p) => normalizeForCompare(p, platform)));
  rootAncestorIds.add(rootId);

  if (normalizeForCompare(heldPath, platform) !== normalizeForCompare(canonicalRoot, platform)) {
    const heldChain = ancestorChain(heldPath, platform);
    for (const id of heldChain.identities) rootAncestorIds.add(id);
    for (const p of heldChain.paths) rootAncestorPaths.add(normalizeForCompare(p, platform));
  }

  for (const rawExcluded of excludedDirs) {
    if (!rawExcluded) continue;
    const excludedCanonical = canonicalizeExistingOrNearest(rawExcluded);
    const excludedNormalized = normalizeForCompare(excludedCanonical, platform);

    // 1. Canonical path checks: ancestor match, root inside excluded, or root containing excluded.
    if (
      rootAncestorPaths.has(excludedNormalized) ||
      sameOrInside(canonicalRoot, excludedCanonical, platform) ||
      sameOrInside(excludedCanonical, canonicalRoot, platform) ||
      sameOrInside(heldPath, excludedCanonical, platform) ||
      sameOrInside(excludedCanonical, heldPath, platform)
    ) {
      return true;
    }

    // 2. `(dev, ino)` identity checks in both directions for existing protected folders.
    const excludedId = directoryIdentity(excludedCanonical, platform);
    if (excludedId !== null) {
      if (rootAncestorIds.has(excludedId)) return true;
      const excludedChain = ancestorChain(excludedCanonical, platform);
      if (excludedChain.identities.has(rootId)) return true;
    }
  }
  return false;
}

function collectDirectoryIdentities(dirs: readonly string[], platform: NodeJS.Platform): Set<string> {
  const ids = new Set<string>();
  for (const dir of dirs) {
    if (!dir) continue;
    const id = directoryIdentity(canonicalizeExistingOrNearest(dir), platform);
    if (id !== null) ids.add(id);
  }
  return ids;
}

/**
 * Defense-in-depth scan of Ovis state folders collecting top-level regular files' `(dev, ino)`
 * identities directly inside each `stateDir` (depth 0, where `devices.json`, identity, token,
 * account, relay, and machine files live). Never recurses into subdirectories (releases, runtimes,
 * logs, caches): hardlinks at any depth are already refused by construction (`leafStat.links > 1`),
 * mount crossings are refused by `entryStat.device !== rootStat.device`, and protected directory
 * subtrees are refused by `isForbiddenRoot` and intermediate directory identity checks.
 *
 * Fails CLOSED (`503 state_guard_unavailable`) if any existing state directory cannot be opened or
 * read completely (I/O error, permission error, or top-level entry sanity bound exceeded); only
 * missing paths (`ENOENT`/`ENOTDIR`), non-directory entries, and dangling symlinks/junctions are
 * skipped.
 */
const MAX_STATE_LINK_HOPS = 16;

function normalizeWindowsLinkTarget(linkPath: string, rawTarget: string): string {
  let target = rawTarget;
  if (target.startsWith("\\\\?\\UNC\\") || target.startsWith("\\??\\UNC\\")) {
    target = `\\\\${target.slice(8)}`;
  } else if (target.startsWith("\\\\?\\") || target.startsWith("\\??\\")) {
    target = target.slice(4);
  }
  return resolve(dirname(linkPath), target);
}

/**
 * Resolves a Windows symlink or NTFS directory junction (`<JUNCTION>`) via `readlinkSync` + `lstatSync`.
 * Bun on Windows throws `EUNKNOWN` (-4094) from `statSync`/`realpathSync` on live NTFS junctions while
 * `readlinkSync` returns the junction target cleanly. Bounds hops and detects cycles (returning `null`
 * like `ELOOP`), skips dangling/non-directory targets (`null`), and fails closed on genuine I/O errors.
 */
function resolveWindowsStateLinkTarget(
  stateDir: string,
  failGuard: (reason: string) => ScopedFileError,
): string | null {
  let cursor = stateDir;
  const seen = new Set<string>([cursor.toLowerCase()]);
  for (let hop = 0; hop < MAX_STATE_LINK_HOPS; hop += 1) {
    let rawTarget: string;
    try {
      rawTarget = readlinkSync(cursor, "utf8");
    } catch (error) {
      if (isNotFoundError(error) || isUnfollowableSymlinkError(error)) return null;
      throw failGuard("Protected Ovis state directory could not be resolved.");
    }
    const next = normalizeWindowsLinkTarget(cursor, rawTarget);
    const key = next.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);

    let nextEntry;
    try {
      nextEntry = lstatSync(next, { throwIfNoEntry: false });
    } catch (error) {
      if (isNotFoundError(error) || isUnfollowableSymlinkError(error)) return null;
      throw failGuard("Protected Ovis state directory could not be resolved.");
    }
    if (nextEntry === undefined) return null;
    if (!nextEntry.isSymbolicLink()) {
      return nextEntry.isDirectory() ? next : null;
    }
    cursor = next;
  }
  return null;
}

export function collectStateFileIdentities(
  stateDirs: readonly string[],
  platform: NodeJS.Platform,
  maxEntries: number,
  openDirectory: (path: string) => Held = openHeldDirectory,
): Set<string> {
  const ids = new Set<string>();
  const visitedDirs = new Set<string>();
  let seen = 0;

  const failGuard = (reason: string): ScopedFileError => new ScopedFileError(503, "state_guard_unavailable", reason);

  const scanPosixTopLevel = (dir: string): void => {
    let dirStat;
    try {
      dirStat = lstatSync(dir, { bigint: true });
    } catch (error) {
      if (isNotFoundError(error)) return;
      throw failGuard("Protected Ovis state directory could not be inspected.");
    }
    if (!dirStat.isDirectory()) {
      throw failGuard("Protected Ovis state path is not a directory.");
    }
    const dirId = `${dirStat.dev}:${dirStat.ino}`;
    if (visitedDirs.has(dirId)) return;
    visitedDirs.add(dirId);

    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      throw failGuard("Protected Ovis state directory could not be read completely.");
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) {
        throw failGuard("Protected Ovis state directory exceeded maximum verification entry count.");
      }
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      const full = join(dir, entry.name);
      try {
        const st = lstatSync(full, { bigint: true });
        if (st.isFile()) ids.add(`${st.dev}:${st.ino}`);
      } catch (error) {
        if (isNotFoundError(error)) continue;
        throw failGuard("Protected Ovis state file could not be verified.");
      }
    }
  };

  const scanWindowsTopLevel = (dirHeld: Held, dirPath: string): void => {
    let dirId: string;
    try {
      dirId = dirHeld.stat().identity;
    } catch {
      throw failGuard("Protected Ovis state directory identity could not be read.");
    }
    if (visitedDirs.has(dirId)) return;
    visitedDirs.add(dirId);

    let entries;
    try {
      entries = readdirSync(dirPath, { withFileTypes: true });
    } catch {
      throw failGuard("Protected Ovis state directory could not be read completely.");
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) {
        throw failGuard("Protected Ovis state directory exceeded maximum verification entry count.");
      }
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      try {
        const st = dirHeld.statEntry(entry.name);
        if (st !== null && st.file) ids.add(st.identity);
      } catch (error) {
        if (isNotFoundError(error) || /not a plain entry/i.test(String(error))) continue;
        throw failGuard("Protected Ovis state file could not be verified.");
      }
    }
  };

  for (const stateDir of stateDirs) {
    if (!stateDir) continue;
    let stateEntry;
    try {
      stateEntry = lstatSync(stateDir, { throwIfNoEntry: false });
    } catch (error) {
      if (isNotFoundError(error)) continue;
      throw failGuard("Protected Ovis state directory could not be inspected.");
    }
    if (stateEntry === undefined) continue;

    let realState: string;
    if (stateEntry.isSymbolicLink()) {
      if (platform === "win32") {
        const resolved = resolveWindowsStateLinkTarget(stateDir, failGuard);
        if (resolved === null) continue;
        realState = resolved;
      } else {
        let targetStat;
        try {
          targetStat = statSync(stateDir, { throwIfNoEntry: false });
        } catch (error) {
          if (isNotFoundError(error) || isUnfollowableSymlinkError(error)) continue;
          throw failGuard("Protected Ovis state directory could not be resolved.");
        }
        if (targetStat === undefined || !targetStat.isDirectory()) continue;
        try {
          realState = realpathSync(stateDir);
        } catch (error) {
          if (isNotFoundError(error) || isUnfollowableSymlinkError(error)) continue;
          throw failGuard("Protected Ovis state directory could not be resolved.");
        }
      }
    } else {
      if (!stateEntry.isDirectory()) continue;
      if (platform === "win32") {
        realState = stateDir;
      } else {
        try {
          realState = realpathSync(stateDir);
        } catch (error) {
          if (isNotFoundError(error)) continue;
          throw failGuard("Protected Ovis state directory could not be resolved.");
        }
      }
    }

    if (platform === "win32") {
      let held: Held | null = null;
      try {
        held = openDirectory(realState);
        scanWindowsTopLevel(held, held.path() ?? realState);
      } catch (error) {
        if (error instanceof ScopedFileError) throw error;
        if (isNotFoundError(error)) continue;
        let targetMissing = false;
        try {
          targetMissing = lstatSync(realState, { throwIfNoEntry: false }) === undefined;
        } catch (statError) {
          targetMissing = isNotFoundError(statError);
        }
        if (targetMissing) continue;
        throw failGuard("Protected Ovis state directory could not be opened for verification.");
      } finally {
        held?.close();
      }
    } else {
      scanPosixTopLevel(realState);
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
  readonly rootStat: HeldStat;
  readonly identity: string;
  readonly stateDirs: readonly string[];
  readonly excludedDirs: readonly string[];
  readonly platform: NodeJS.Platform;
  readonly stateWalkMaxEntries: number;
}

export interface HeldRootLease extends BoundScopedRoot {
  /** Idempotently releases this borrower's reference; closes the underlying handle if closing and now idle. */
  release(): void;
}

interface PoolEntry {
  readonly key: string;
  readonly ownerServerId: string;
  readonly workspaceId: string;
  readonly declaredFolder: string;
  readonly canonicalRoot: string;
  readonly held: Held;
  readonly rootStat: HeldStat;
  readonly identity: string;
  inUse: number;
  closing: boolean;
  closed: boolean;
}

interface LookupToken {
  invalidated: boolean;
}

export interface ScopedRootRegistryOptions {
  readonly stateDir: string;
  readonly siblingStateDirs?: readonly (string | null | undefined)[];
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly ownerServerId?: () => string;
  readonly platform?: NodeJS.Platform;
  /** Single-workspace, zero-git folder resolver. Defaults to `herdr.workspaceFolder`. */
  readonly resolveWorkspaceFolder?: (workspaceId: string) => Promise<string | null>;
  /** Test convenience: derives `resolveWorkspaceFolder` from a snapshot when `resolveWorkspaceFolder` is omitted. */
  readonly snapshot?: () => Promise<ScopedWorkspaceSnapshot>;
  readonly maxHandles?: number;
  /** Test seam to wrap or instrument directory handle opens. Defaults to `openHeldDirectory`. */
  readonly openDirectory?: (path: string) => Held;
  /** Test seam for reading Linux `/proc/self/mountinfo`. */
  readonly readMountInfo?: () => string;
  /** Test/safety seam for maximum top-level state-directory entries walked before failing closed. */
  readonly stateWalkMaxEntries?: number;
}

/**
 * Owning-host registry of bound workspace roots keyed by `(ownerServerId, workspaceId)`.
 * Keeps open `Held` directory descriptors in a bounded, reference-counted LRU pool so an in-use
 * descriptor is never closed while a request is reading through it, and concurrent swaps at or
 * above the workspace root cannot redirect relative file opens to another directory.
 */
export class ScopedRootRegistry {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly draining = new Set<PoolEntry>();
  /** Transient per-workspace in-flight lookup tokens; keys are removed in `finally` when idle. */
  private readonly inFlight = new Map<string, Set<LookupToken>>();
  private readonly stateDirs: readonly string[];
  private readonly excludedDirs: readonly string[];
  private readonly ownerServerId: () => string;
  private readonly platform: NodeJS.Platform;
  private readonly resolveWorkspaceFolder: (workspaceId: string) => Promise<string | null>;
  private readonly maxHandles: number;
  private readonly openDirectory: (path: string) => Held;
  private readonly readMountInfo: () => string;
  private readonly stateWalkMaxEntries: number;
  private stopped = false;
  private globalGeneration = 0;

  constructor(options: ScopedRootRegistryOptions) {
    this.platform = options.platform ?? process.platform;
    this.ownerServerId = options.ownerServerId ?? (() => "local");
    if (options.resolveWorkspaceFolder !== undefined) {
      this.resolveWorkspaceFolder = options.resolveWorkspaceFolder;
    } else if (options.snapshot !== undefined) {
      const snapFn = options.snapshot;
      this.resolveWorkspaceFolder = async (workspaceId) => workspaceRootFolder(await snapFn(), workspaceId);
    } else {
      this.resolveWorkspaceFolder = (workspaceId) => workspaceFolder(workspaceId);
    }
    this.maxHandles = Math.max(1, options.maxHandles ?? MAX_SCOPED_ROOT_HANDLES);
    this.openDirectory = options.openDirectory ?? openHeldDirectory;
    this.readMountInfo = options.readMountInfo ?? (() => readFileSync("/proc/self/mountinfo", "utf8"));
    this.stateWalkMaxEntries = Math.max(1, options.stateWalkMaxEntries ?? DEFAULT_STATE_WALK_MAX_ENTRIES);

    const home = options.homeDir ?? userHome();
    const env = options.env ?? (options.homeDir !== undefined ? { XDG_CONFIG_HOME: join(home, ".config") } : process.env);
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

  get activeHandles(): number {
    return this.entries.size + this.draining.size;
  }

  /** Number of workspace keys currently tracked in the transient in-flight map (0 when idle). */
  get pendingKeysSize(): number {
    return this.inFlight.size;
  }

  /**
   * Acquires a reference-counted lease on the workspace's bound root handle.
   * Callers MUST invoke `lease.release()` in a `finally` block.
   */
  async acquire(workspaceId: string): Promise<HeldRootLease> {
    assertSupportedScopedPlatform(this.platform);
    if (this.stopped) {
      throw new ScopedFileError(503, "registry_stopped", "Scoped workspace file registry has stopped.");
    }
    const trimmed = workspaceId.trim();
    if (trimmed === "") {
      throw new ScopedFileError(400, "missing_workspace_id", "workspace_id is required.");
    }

    const owner = this.ownerServerId();
    const key = `${owner}:${trimmed}`;
    const startGen = this.globalGeneration;
    const token: LookupToken = { invalidated: false };
    let waiters = this.inFlight.get(trimmed);
    if (!waiters) {
      waiters = new Set();
      this.inFlight.set(trimmed, waiters);
    }
    waiters.add(token);

    try {
      const declaredFolder = await this.resolveWorkspaceFolder(trimmed);

      if (this.stopped) {
        throw new ScopedFileError(503, "registry_stopped", "Scoped workspace file registry has stopped.");
      }
      if (this.globalGeneration !== startGen || token.invalidated) {
        throw new ScopedFileError(409, "root_unavailable", "The workspace root was evicted while binding.");
      }

      if (declaredFolder === null || declaredFolder === "") {
        this.markClosing(key);
        this.invalidateOtherInFlight(trimmed, token);
        throw new ScopedFileError(404, "workspace_not_found", "No such workspace on this host.");
      }

      const cached = this.entries.get(key);
      if (cached !== undefined && !cached.closing) {
        if (cached.declaredFolder === declaredFolder) {
          const livePath = cached.held.path();
          if (isUnlinkedHeldPath(livePath, this.platform)) {
            this.markClosing(key);
            this.invalidateOtherInFlight(trimmed, token);
            throw new ScopedFileError(409, "root_unavailable", "The workspace root is no longer available.");
          }
          // Refresh LRU recency.
          this.entries.delete(key);
          this.entries.set(key, cached);
          return this.borrow(cached);
        }
        // Folder changed for this workspace: retire the old entry directly and invalidate any earlier
        // concurrent in-flight lookups WITHOUT invalidating this request's own lookup token.
        this.markClosing(key);
        this.invalidateOtherInFlight(trimmed, token);
      }

      // Ensure a handle slot is available BEFORE opening a new OS descriptor: evict only idle entries.
      this.ensureSlotAvailable();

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
        rootHeld = this.openDirectory(canonicalRoot);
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
        // Re-check stop/evict races in case a re-entrant callback changed state while opening.
        if (this.stopped) {
          throw new ScopedFileError(503, "registry_stopped", "Scoped workspace file registry has stopped.");
        }
        if (this.globalGeneration !== startGen || token.invalidated) {
          throw new ScopedFileError(409, "root_unavailable", "The workspace root was evicted while binding.");
        }

        const heldPath = rootHeld.path();
        if (isUnlinkedHeldPath(heldPath, this.platform) || !rootHeld.isAt(canonicalRoot)) {
          throw new ScopedFileError(403, "root_moved", "Workspace root changed while binding.");
        }
        const rootStat = rootHeld.stat();
        if (isForbiddenRoot(rootStat, canonicalRoot, heldPath!, this.excludedDirs, this.platform)) {
          throw new ScopedFileError(
            403,
            "forbidden_root",
            "Workspace root overlaps a protected Ovis state or credential directory.",
          );
        }
        verifyRootMountAtBind(rootStat, heldPath!, this.excludedDirs, this.platform, this.readMountInfo);

        this.ensureSlotAvailable();

        const entry: PoolEntry = {
          key,
          ownerServerId: owner,
          workspaceId: trimmed,
          declaredFolder,
          canonicalRoot,
          held: rootHeld,
          rootStat,
          identity: rootStat.identity,
          inUse: 0,
          closing: false,
          closed: false,
        };
        this.entries.set(key, entry);
        return this.borrow(entry);
      } catch (error) {
        try {
          rootHeld.close();
        } catch {
          // ignore close error on refusal
        }
        throw error;
      }
    } finally {
      waiters.delete(token);
      if (waiters.size === 0) {
        this.inFlight.delete(trimmed);
      }
    }
  }

  evict(workspaceId: string): void {
    this.invalidateAllInFlight(workspaceId);
    const suffix = `:${workspaceId}`;
    for (const key of [...this.entries.keys()]) {
      if (key.endsWith(suffix)) this.markClosing(key);
    }
  }

  evictMany(workspaceIds: Iterable<string>): void {
    for (const id of workspaceIds) {
      this.evict(id);
    }
  }

  clear(): void {
    this.globalGeneration += 1;
    for (const key of [...this.entries.keys()]) {
      this.markClosing(key);
    }
  }

  stop(): void {
    this.stopped = true;
    this.clear();
  }

  dispose(): void {
    this.stop();
  }

  private invalidateAllInFlight(workspaceId: string): void {
    const waiters = this.inFlight.get(workspaceId);
    if (!waiters) return;
    for (const token of waiters) {
      token.invalidated = true;
    }
  }

  private invalidateOtherInFlight(workspaceId: string, self: LookupToken): void {
    const waiters = this.inFlight.get(workspaceId);
    if (!waiters) return;
    for (const token of waiters) {
      if (token !== self) token.invalidated = true;
    }
  }

  private borrow(entry: PoolEntry): HeldRootLease {
    entry.inUse += 1;
    let released = false;
    return {
      ownerServerId: entry.ownerServerId,
      workspaceId: entry.workspaceId,
      declaredFolder: entry.declaredFolder,
      canonicalRoot: entry.canonicalRoot,
      held: entry.held,
      rootStat: entry.rootStat,
      identity: entry.identity,
      stateDirs: this.stateDirs,
      excludedDirs: this.excludedDirs,
      platform: this.platform,
      stateWalkMaxEntries: this.stateWalkMaxEntries,
      release: () => {
        if (released) return;
        released = true;
        entry.inUse -= 1;
        this.closeIfDrained(entry);
      },
    };
  }

  private ensureSlotAvailable(): void {
    while (this.entries.size + this.draining.size >= this.maxHandles) {
      let idleKey: string | undefined;
      for (const [candidateKey, candidate] of this.entries) {
        if (candidate.inUse === 0) {
          idleKey = candidateKey;
          break;
        }
      }
      if (idleKey === undefined) {
        throw new ScopedFileError(
          503,
          "pool_exhausted",
          "All scoped workspace root handle slots are currently in use.",
        );
      }
      this.markClosing(idleKey);
    }
  }

  private markClosing(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    existing.closing = true;
    if (existing.inUse === 0) {
      this.closeEntry(existing);
    } else {
      this.draining.add(existing);
    }
  }

  private closeIfDrained(entry: PoolEntry): void {
    if (entry.closing && entry.inUse === 0) {
      this.draining.delete(entry);
      this.closeEntry(entry);
    }
  }

  private closeEntry(entry: PoolEntry): void {
    if (entry.closed) return;
    entry.closed = true;
    try {
      entry.held.close();
    } catch {
      // ignore double-close errors during cleanup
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
  readonly stat: HeldStat;
  readonly segments: readonly string[];
}

/**
 * Walks `relPath` component-by-component relative to `root.held` (`O_DIRECTORY | O_NOFOLLOW` for
 * directories, `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` for the leaf), enforcing same-device and
 * same-mount (`mountId !== null && mountId === root.rootStat.mountId`) on every intermediate
 * directory and leaf, canonical long-name sensitive-path checks (closing Windows 8.3 aliases),
 * single-link (`links <= 1`) on the leaf, closing every intermediate handle immediately, and
 * running fail-closed state-folder identity verification before returning `leaf`.
 * Caller MUST close `leaf` in a `finally` block.
 */
export function openRelativeFromHeld(root: BoundScopedRoot, relPath: string): OpenedScopedFile {
  assertSupportedScopedPlatform(root.platform);
  const segments = validateRelativePath(relPath);
  if (isDeniedRelativePath(segments)) {
    throw new ScopedFileError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
  }
  if (root.rootStat.mountId === null) {
    throw new ScopedFileError(403, "cross_mount_refused", "Workspace root mount identity could not be verified.");
  }

  let rootRealPath = root.held.path();
  if (rootRealPath === null) {
    throw new ScopedFileError(403, "path_unverifiable", "Workspace root path could not be verified.");
  }
  if (isUnlinkedHeldPath(rootRealPath, root.platform)) {
    throw new ScopedFileError(409, "root_unavailable", "The workspace root is no longer available.");
  }

  const realRelativeOrThrow = (openedPath: string | null): string[] => {
    if (openedPath === null) {
      throw new ScopedFileError(403, "path_unverifiable", "Opened handle path could not be verified.");
    }
    let relSegments = relativeSegmentsUnderRoot(openedPath, rootRealPath!, root.platform);
    if (relSegments === null) {
      // Re-read rootRealPath once in case the bound root directory was renamed concurrently.
      const refreshedRoot = root.held.path();
      if (refreshedRoot === null) {
        throw new ScopedFileError(403, "path_unverifiable", "Workspace root path could not be verified.");
      }
      if (isUnlinkedHeldPath(refreshedRoot, root.platform)) {
        throw new ScopedFileError(409, "root_unavailable", "The workspace root is no longer available.");
      }
      rootRealPath = refreshedRoot;
      relSegments = relativeSegmentsUnderRoot(openedPath, rootRealPath, root.platform);
    }
    if (relSegments === null) {
      throw new ScopedFileError(403, "path_unverifiable", "Opened handle path could not be verified under the workspace root.");
    }
    return relSegments;
  };

  const excludedDirIds = collectDirectoryIdentities(root.excludedDirs, root.platform);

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
      let nextStat: HeldStat;
      try {
        nextStat = next.stat();
      } catch (error) {
        try {
          next.close();
        } catch {
          // ignore close error
        }
        throw classifyOpenError(error, cur, seg, false);
      }
      try {
        // Same-device and same-mount invariants block crossing filesystem and bind-mount boundaries.
        if (nextStat.device !== root.rootStat.device) {
          throw new ScopedFileError(403, "cross_device_refused", "Workspace file reads cannot cross filesystem or mount boundaries.");
        }
        if (nextStat.mountId === null || nextStat.mountId !== root.rootStat.mountId) {
          throw new ScopedFileError(403, "cross_mount_refused", "Workspace file reads cannot cross mount boundaries.");
        }
        if (excludedDirIds.has(nextStat.identity)) {
          throw new ScopedFileError(403, "forbidden_root", "Target path enters a protected state or credential directory.");
        }
        // Verify canonical long-name path on every opened intermediate directory (closes 8.3 aliases).
        const realDirSegments = realRelativeOrThrow(next.path());
        if (
          isDeniedRelativePath(realDirSegments) ||
          isDeniedRelativePath([...realDirSegments, ...segments.slice(i + 1)])
        ) {
          throw new ScopedFileError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
        }
      } catch (error) {
        try {
          next.close();
        } catch {
          // ignore close error
        }
        throw error;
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
    // Single-link invariant closes hardlink escapes across all protected folders by construction.
    if (leafStat.links > 1) {
      throw new ScopedFileError(403, "hardlink_refused", "Files with multiple hard links cannot be read in scoped workspace access.");
    }
    // Same-device and same-mount invariants on the leaf file.
    if (leafStat.device !== root.rootStat.device) {
      throw new ScopedFileError(403, "cross_device_refused", "Workspace file reads cannot cross filesystem or mount boundaries.");
    }
    if (leafStat.mountId === null || leafStat.mountId !== root.rootStat.mountId) {
      throw new ScopedFileError(403, "cross_mount_refused", "Workspace file reads cannot cross mount boundaries.");
    }
    const rootPathNow = root.held.path();
    if (rootPathNow === null) {
      throw new ScopedFileError(403, "path_unverifiable", "Workspace root path could not be verified.");
    }
    if (isUnlinkedHeldPath(rootPathNow, root.platform)) {
      throw new ScopedFileError(409, "root_unavailable", "The workspace root is no longer available.");
    }
    rootRealPath = rootPathNow;

    // Verify canonical long-name path on the opened leaf handle (closes Windows 8.3 short-name aliases).
    const leafPath = leaf.path();
    const realLeafSegments = realRelativeOrThrow(leafPath);
    if (isDeniedRelativePath(realLeafSegments)) {
      throw new ScopedFileError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
    }

    // Fail-closed defense-in-depth top-level state-folder identity check.
    const stateIdentities = collectStateFileIdentities(
      root.stateDirs,
      root.platform,
      root.stateWalkMaxEntries,
    );
    if (stateIdentities.has(leafStat.identity)) {
      throw new ScopedFileError(403, "state_file_refused", "Target file matches a protected Ovis state file.");
    }

    for (const excluded of root.excludedDirs) {
      if (!excluded) continue;
      const excludedCanonical = canonicalizeExistingOrNearest(excluded);
      if (sameOrInside(leafPath!, excludedCanonical, root.platform)) {
        throw new ScopedFileError(403, "forbidden_root", "Target file lies inside a protected state or credential directory.");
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
    let hitEof = false;
    while (totalRead < toReadTotal) {
      const chunk = Math.min(READ_CHUNK_BYTES, toReadTotal - totalRead);
      const got = leaf.read(out, totalRead, chunk, offset + totalRead);
      if (got <= 0) {
        hitEof = true;
        break;
      }
      totalRead += got;
    }

    let truncated = !hitEof && offset + totalRead < stat.size;
    if (!hitEof && !truncated && totalRead === limit) {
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
