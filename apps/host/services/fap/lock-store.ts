import { lstatSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { JsonObject } from "../../../../packages/fap-link/link.ts";
import { privateStateFs, writePrivateState } from "../../platform/private-state.ts";

export type HandoffLockMode = "takeover" | "co-attach";

export interface PersistedHandoffLock {
  readonly herdrIdentity: string;
  readonly paneId: string;
  readonly mode: HandoffLockMode;
  readonly generation: number;
}

export interface RuntimeHandoffLock extends PersistedHandoffLock {
  readonly boundAtEpoch?: number;
}

export interface ReleasedHandoffTombstone {
  readonly herdrIdentity: string;
  readonly threadId: string;
  readonly paneId: string;
}

const LOCK_FILE_VERSION = 2;
const UNSUPPORTED_DIR_FSYNC_CODES = new Set(["EINVAL", "EBADF", "EPERM", "ENOSYS", "EOPNOTSUPP"]);

interface LockStateFile {
  readonly version: typeof LOCK_FILE_VERSION;
  readonly locks: Record<string, PersistedHandoffLock>;
  readonly tombstones: readonly ReleasedHandoffTombstone[];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isObject(value)) return undefined;
  const field = value[key];
  return typeof field === "string" && field.trim() !== "" ? field.trim() : undefined;
}

export function isHandoffLockMode(value: unknown): value is HandoffLockMode {
  return value === "takeover" || value === "co-attach";
}

export function tombstoneKey(herdrIdentity: string, threadId: string, paneId: string): string {
  return JSON.stringify([herdrIdentity, threadId, paneId]);
}

export function loadLockState(lockStatePath: string | undefined): {
  locks: Map<string, PersistedHandoffLock>;
  tombstones: Map<string, ReleasedHandoffTombstone>;
  nextGeneration: number;
  corrupt: boolean;
} {
  const locks = new Map<string, PersistedHandoffLock>();
  const tombstones = new Map<string, ReleasedHandoffTombstone>();
  let maxGen = 0;
  if (lockStatePath === undefined) {
    return { locks, tombstones, nextGeneration: 1, corrupt: false };
  }

  let stats;
  try {
    stats = lstatSync(lockStatePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { locks, tombstones, nextGeneration: 1, corrupt: false };
    }
    console.warn(`fap-handoff-locks: could not stat ${lockStatePath}:`, error instanceof Error ? error.message : String(error));
    return { locks, tombstones, nextGeneration: 1, corrupt: true };
  }

  if (stats.isSymbolicLink() || !stats.isFile()) {
    console.warn(`fap-handoff-locks: refusing non-regular lock file ${lockStatePath}`);
    return { locks, tombstones, nextGeneration: 1, corrupt: true };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(lockStatePath, "utf8")) as unknown;
  } catch (error) {
    console.warn(`fap-handoff-locks: corrupt lock file ${lockStatePath}:`, error instanceof Error ? error.message : String(error));
    return { locks, tombstones, nextGeneration: 1, corrupt: true };
  }

  if (!isObject(raw) || raw["version"] !== LOCK_FILE_VERSION) {
    console.warn(`fap-handoff-locks: invalid schema version in ${lockStatePath}`);
    return { locks, tombstones, nextGeneration: 1, corrupt: true };
  }
  if (!isObject(raw["locks"]) || !Array.isArray(raw["tombstones"])) {
    console.warn(`fap-handoff-locks: malformed locks/tombstones in ${lockStatePath}`);
    return { locks, tombstones, nextGeneration: 1, corrupt: true };
  }

  for (const [threadId, value] of Object.entries(raw["locks"])) {
    if (threadId.trim() === "" || !isObject(value)) {
      return { locks: new Map(), tombstones: new Map(), nextGeneration: 1, corrupt: true };
    }
    const herdrIdentity = stringField(value, "herdrIdentity");
    const paneId = stringField(value, "paneId");
    const mode = value["mode"];
    const gen = value["generation"];
    if (
      herdrIdentity === undefined
      || paneId === undefined
      || !isHandoffLockMode(mode)
      || typeof gen !== "number"
      || !Number.isSafeInteger(gen)
      || gen <= 0
    ) {
      return { locks: new Map(), tombstones: new Map(), nextGeneration: 1, corrupt: true };
    }
    locks.set(threadId, { herdrIdentity, paneId, mode, generation: gen });
    if (gen > maxGen) maxGen = gen;
  }

  for (const entry of raw["tombstones"]) {
    if (!isObject(entry)) {
      return { locks: new Map(), tombstones: new Map(), nextGeneration: 1, corrupt: true };
    }
    const herdrIdentity = stringField(entry, "herdrIdentity");
    const threadId = stringField(entry, "threadId");
    const paneId = stringField(entry, "paneId");
    if (herdrIdentity === undefined || threadId === undefined || paneId === undefined) {
      return { locks: new Map(), tombstones: new Map(), nextGeneration: 1, corrupt: true };
    }
    tombstones.set(tombstoneKey(herdrIdentity, threadId, paneId), { herdrIdentity, threadId, paneId });
  }

  return { locks, tombstones, nextGeneration: maxGen + 1, corrupt: false };
}

export function defaultVerifyDirectorySync(directory: string): void {
  let fd: number | null = null;
  try {
    fd = privateStateFs.openSync(directory, "r");
    privateStateFs.fsyncSync(fd);
  } finally {
    if (fd !== null) {
      try { privateStateFs.closeSync(fd); } catch {}
    }
  }
}

export function persistLockState(
  lockStatePath: string | undefined,
  locks: ReadonlyMap<string, RuntimeHandoffLock>,
  tombstones: ReadonlyMap<string, ReleasedHandoffTombstone>,
  platform: NodeJS.Platform = process.platform,
  verifyDirectorySync: (directory: string) => void = defaultVerifyDirectorySync,
): { readonly ok: true } | { readonly ok: false; readonly error: unknown } {
  if (lockStatePath === undefined) return { ok: true };
  const serializedLocks: Record<string, PersistedHandoffLock> = {};
  for (const [threadId, entry] of locks) {
    serializedLocks[threadId] = {
      herdrIdentity: entry.herdrIdentity,
      paneId: entry.paneId,
      mode: entry.mode,
      generation: entry.generation,
    };
  }
  const doc: LockStateFile = {
    version: LOCK_FILE_VERSION,
    locks: serializedLocks,
    tombstones: [...tombstones.values()],
  };
  try {
    const written = writePrivateState(lockStatePath, doc, platform);
    if (platform !== "win32" && !written.directorySynced) {
      try {
        verifyDirectorySync(dirname(lockStatePath));
      } catch (dirError) {
        const code = (dirError as NodeJS.ErrnoException | undefined)?.code;
        if (code === undefined || !UNSUPPORTED_DIR_FSYNC_CODES.has(code)) {
          console.warn(`fap-handoff-locks: parent directory fsync failed for ${lockStatePath}:`, dirError instanceof Error ? dirError.message : String(dirError));
          return { ok: false, error: dirError };
        }
      }
    }
    return { ok: true };
  } catch (error) {
    console.warn(`fap-handoff-locks: could not save ${lockStatePath}:`, error instanceof Error ? error.message : String(error));
    return { ok: false, error };
  }
}
