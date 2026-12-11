import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { holdFolderForLife, holdForLife, OwnerGuardBusy, pinFolder } from "./owner-guard.ts";

/** on Windows, the file whose lock says which server serves herdr-core from a state folder */
const STATE_OWNER = "herdr-core.own";

/** A directory of its own at `dir`: not a link, a Windows junction, or anything else that is no directory. */
export function realStateDirectory(dir: string): boolean {
  return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** The state folder is not this server's to use: nothing may be written there. */
export class StateFolderRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateFolderRefusal";
  }
}

/**
 * Refuses a `.` or `..` segment in `path`, the value of `setting`, rather than resolve it (as releaseIn in
 * update-state.ts refuses one): on POSIX a lookup follows a link before the `..` after it, where a `join` drops both
 * first, so the lease and the files written would be in two folders, and a trailing `/.` names the folder a link points
 * to. A symlinked ancestor without one stays allowed.
 */
export function refuseDotSegments(path: string, setting: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32" || !path.split("/").some((segment) => segment === "." || segment === "..")) return;
  throw new StateFolderRefusal(`${setting} ${path} has a "." or ".." in it, which names one folder to a lock and another to the files written there: set it without them`);
}

/**
 * The state folder's entry as every check and writer names it, its dot segments refused (refuseDotSegments). On POSIX a
 * trailing slash makes a path to a link name the folder it points to, so it is checked, held and written as written
 * without one. Nothing else of the spelling is changed.
 */
export function stateFolderEntry(given: string, platform: NodeJS.Platform = process.platform): string {
  refuseDotSegments(given, "the state directory", platform);
  return platform === "win32" ? given : given.replace(/\/+$/, "") || (given === "" ? "" : "/");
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

const busy = (held: string, error: unknown): unknown =>
  error instanceof OwnerGuardBusy ? new StateFolderRefusal(`Another Ovis owns this state directory: ${held} is held`) : error;

/**
 * The lock one server serving herdr-core from a state folder holds for its life: a kernel lock (owner-guard.ts), which a
 * killed holder lets go of, and which another spelling of the folder reaches as the same one: on the folder itself on
 * POSIX, so a start that is refused afterwards leaves nothing in it, and on a file in it on Windows (LockFileEx), where
 * a folder cannot be locked: there the folder is pinned first (holdOnWindows).
 */
export function holdStateFolder(stateDir: string, platform: NodeJS.Platform = process.platform): () => void {
  if (platform === "win32") return holdOnWindows(stateDir, "exclusive");
  try { return holdFolderForLife(stateDir); }
  catch (error) { throw busy(stateDir, error); }
}

/**
 * A hold on `stateDir` on Windows: the folder pinned (pinFolder: never a junction, and not to be renamed or replaced by
 * one while held), then its lock file STATE_OWNER made and locked in it, `exclusive` for herdr-core and `shared` for a
 * server serving herdr, so the two keep each other out and servers serving herdr share it.
 */
function holdOnWindows(stateDir: string, kind: "shared" | "exclusive"): () => void {
  let unpin: () => void;
  try { unpin = pinFolder(stateDir); }
  catch (error) {
    // a junction put in the folder's place since it was checked is refused as one
    refuseStateFolderEntry(stateDir, "win32");
    throw error;
  }
  const held = join(stateDir, STATE_OWNER);
  let release: () => void;
  try { release = holdForLife(held, kind); }
  catch (error) { unpin(); throw busy(held, error); }
  return () => {
    try { release(); }
    finally { unpin(); }
  };
}

/**
 * What every server checks of its state folder, named by stateFolderEntry, before its first write there (telemetry.json
 * first of all), whichever runtime it serves: the folder, made only when there is none, is a real directory of this
 * account's. The server then holds a shared lease on it for its life, so herdr-core's hold and any other server's lease
 * keep each other out for as long as either runs, whichever started first, while servers serving herdr share it: on the
 * folder itself on POSIX, on its lock file in the pinned folder on Windows (holdOnWindows). A server serving herdr-core
 * already holds the folder (startRuntime): `heldHere` takes no second hold. Returns the lease's release.
 */
export function claimStateFolder(stateDir: string, { heldHere }: { heldHere: boolean }, platform: NodeJS.Platform = process.platform): () => void {
  if (lstatSync(stateDir, { throwIfNoEntry: false }) === undefined) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  refuseStateFolderEntry(stateDir, platform);
  if (heldHere) return () => {};
  if (platform === "win32") return holdOnWindows(stateDir, "shared");
  try { return holdFolderForLife(stateDir, "shared"); }
  catch (error) { throw busy(stateDir, error); }
}
