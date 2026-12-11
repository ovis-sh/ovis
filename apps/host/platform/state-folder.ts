import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type HeldFolder, holdFolderForLife, holdForLife, OwnerGuardBusy } from "./owner-guard.ts";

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
 * a folder cannot be locked.
 */
export function holdStateFolder(stateDir: string, platform: NodeJS.Platform = process.platform): StateFolderHold {
  const held = platform === "win32" ? join(stateDir, STATE_OWNER) : stateDir;
  if (platform === "win32") {
    try { return holdForLife(held, "exclusive"); }
    catch (error) { throw busy(held, error); }
  }
  let folder: HeldFolder;
  try { folder = holdFolderForLife(stateDir); }
  catch (error) { throw busy(held, error); }
  try { refuseUnlessHeld(stateDir, folder); }
  catch (error) { folder(); throw error; }
  return folder;
}

/** A hold on a state folder (holdStateFolder), called to let go of it: on POSIX the folder it holds (HeldFolder). */
export type StateFolderHold = (() => void) & Partial<HeldFolder>;

/**
 * Refuses unless the folder a POSIX hold opened is this account's and is the one at `stateDir` now: every look by name
 * before the hold, and every write by name after it, reach the folder the lock is on. A folder put in its place since
 * (a link, another real folder, another account's) is refused, whichever moment it came in.
 */
function refuseUnlessHeld(stateDir: string, held: Pick<HeldFolder, "dev" | "ino" | "uid">): void {
  if (held.uid !== process.geteuid?.()) throw new StateFolderRefusal(`the state directory is not owned by this user: ${stateDir}. Run Ovis as the account that owns it, or set OVIS_STATE_DIR to a folder of your own`);
  const now = lstatSync(stateDir, { throwIfNoEntry: false });
  if (now?.isDirectory() !== true || now.dev !== held.dev || now.ino !== held.ino) {
    throw new StateFolderRefusal(`the state directory changed while it was checked: ${stateDir} is no longer the folder that was checked and held. Start Ovis again, and keep other programs from moving that folder`);
  }
}

/**
 * What every server checks of its state folder, named by stateFolderEntry, before its first write there (telemetry.json
 * first of all), whichever runtime it serves: the folder, made only when there is none, is a real directory of this
 * account's. On POSIX the server then holds a shared lease on it for its life, so herdr-core's hold and any other
 * server's lease keep each other out for as long as either runs, whichever started first, while servers serving herdr
 * share it. A server serving herdr-core already holds the folder (startRuntime): `heldHere` takes no second hold. On
 * Windows no lease is taken, as there a shared hold would be exclusive. Returns the lease's release.
 */
export function claimStateFolder(stateDir: string, { heldHere }: { heldHere: StateFolderHold | false }, platform: NodeJS.Platform = process.platform): () => void {
  if (lstatSync(stateDir, { throwIfNoEntry: false }) === undefined) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  refuseStateFolderEntry(stateDir, platform);
  if (platform === "win32") return () => {};
  // this server's own herdr-core hold stands for it only while the folder at the path is the one it holds
  if (heldHere !== false) {
    if (heldHere.dev === undefined || heldHere.ino === undefined || heldHere.uid === undefined) throw new StateFolderRefusal(`the state directory ${stateDir} has no hold of this server's to check it against`);
    refuseUnlessHeld(stateDir, { dev: heldHere.dev, ino: heldHere.ino, uid: heldHere.uid });
    return () => {};
  }
  let lease: HeldFolder;
  try { lease = holdFolderForLife(stateDir, "shared"); }
  catch (error) { throw busy(stateDir, error); }
  try { refuseUnlessHeld(stateDir, lease); }
  catch (error) { lease(); throw error; }
  return lease;
}
