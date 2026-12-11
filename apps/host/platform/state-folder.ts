import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { realStateDirectory } from "../account/legacy-state.ts";
import { holdFolderForLife, holdForLife, OwnerGuardBusy } from "./owner-guard.ts";

/** on Windows, the file whose lock says which server serves herdr-core from a state folder */
const STATE_OWNER = "herdr-core.own";

/** The state folder is not this server's to use: nothing may be written there. */
export class StateFolderRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateFolderRefusal";
  }
}

/**
 * A real directory (createServer's check: a link, a Windows junction, or anything else that is no directory of its own
 * is refused) that this account owns. Windows has no owner uid to check: the folder is in the user's own profile.
 */
export function refuseStateFolderEntry(stateDir: string, platform: NodeJS.Platform = process.platform): void {
  const entry = lstatSync(stateDir, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) throw new StateFolderRefusal(`the state directory is a link: ${stateDir}`);
  if (entry === undefined || !realStateDirectory(stateDir)) throw new StateFolderRefusal(`Not a real state directory: ${stateDir}`);
  if (platform !== "win32" && entry.uid !== process.geteuid?.()) throw new StateFolderRefusal("the state directory is not owned by this user");
}

/**
 * The lock one server serving herdr-core from a state folder holds for its life: a kernel lock (owner-guard.ts), which a
 * killed holder lets go of, and which another spelling of the folder reaches as the same one: on the folder itself on
 * POSIX, so a start that is refused afterwards leaves nothing in it, and on a file in it on Windows (LockFileEx), where
 * a folder cannot be locked.
 */
export function holdStateFolder(stateDir: string, platform: NodeJS.Platform = process.platform): () => void {
  const held = platform === "win32" ? join(stateDir, STATE_OWNER) : stateDir;
  try { return platform === "win32" ? holdForLife(held, "exclusive") : holdFolderForLife(stateDir); }
  catch (error) {
    if (error instanceof OwnerGuardBusy) throw new StateFolderRefusal(`Another Ovis owns this state directory: ${held} is held`);
    throw error;
  }
}

/**
 * What every server checks of its state folder before its first write there (telemetry.json first of all), whichever
 * runtime it serves: the folder, made only when there is none, is a real directory of this account's that no other
 * Ovis holds. A server serving herdr-core holds the lock itself (startRuntime), so `heldHere` skips only that look.
 */
export function claimStateFolder(stateDir: string, { heldHere }: { heldHere: boolean }, platform: NodeJS.Platform = process.platform): void {
  if (lstatSync(stateDir, { throwIfNoEntry: false }) === undefined) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  refuseStateFolderEntry(stateDir, platform);
  if (!heldHere) holdStateFolder(stateDir, platform)();
}
