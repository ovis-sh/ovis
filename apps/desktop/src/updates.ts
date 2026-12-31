/**
 * How the app takes the next version of itself. It fetches that in the background and has it installed as somebody quits, or at
 * once where they say so; Ovis and its agents go on meanwhile, and the app brings the Ovis it carries over at its next start
 * (ovis.ts, `older`). Where it looks is written into it as it is built (electron-builder's app-update.yml).
 */
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, autoUpdater as squirrel } from "electron";
import type { AppUpdater, UpdateDownloadedEvent } from "electron-updater";
import type { Env } from "../../cli/setup/places.ts";

/** `own`: by the installer of Windows, and on a Mac by Squirrel. */
export type Way = "own" | "appimage" | "deb";

/**
 * The way this copy of the app is replaced, or why it is not. An AppImage only where this very program runs from one: APPIMAGE
 * alone may be left over from another that the app was opened from, whose file would be written over. In a folder that cannot be
 * written it could not take its own place either.
 */
export function wayOf({ packaged, env, platform, hasFeed, linuxPackage, execPath, writable }: {
  packaged: boolean; env: Env; platform: NodeJS.Platform; hasFeed: boolean; linuxPackage: string | null; execPath: string; writable: (folder: string) => boolean;
}): { readonly way: Way } | { readonly off: string } {
  if (/^(?:0|false|off|no)$/i.test(env["OVIS_UPDATES"]?.trim() ?? "")) return { off: "turned off by OVIS_UPDATES" };
  if (!packaged) return { off: "it runs from its sources" };
  if (!hasFeed) return { off: "it was built with no place to look" };
  if (platform !== "linux") return { way: "own" };
  const mount = env["APPDIR"]?.replace(/\/+$/, ""), file = env["APPIMAGE"];
  if (file && mount && execPath.startsWith(`${mount}/`)) return writable(dirname(file)) ? { way: "appimage" } : { off: `${dirname(file)} cannot be written` };
  return linuxPackage === "deb" ? { way: "deb" } : { off: "only the AppImage and the .deb replace themselves" };
}

/**
 * How a .deb is installed, behind the question for a password: apt-get brings what it depends on with the same command, fails
 * where it did not install, and stops rather than remove another package. electron-updater hands `file` over with a sign before
 * whatever a shell would read but for `'`. Behind that question the whole command stands between two of those.
 */
export const debCommand = (file: string, asked: boolean): string[] => ["apt-get", "install", "-y", "--no-remove", file.replace(/'/g, asked ? "\\'\\''" : "\\'")];

export interface Held { readonly version: string; readonly file: string }
/** What came of a look for a newer one. `held`: it is here, or on its way. */
export type Looked = "newest" | "held" | "failed";

const EVERY_MS = 60 * 60_000, FIRST_MS = 10_000;
const why = (error: unknown): string => error instanceof Error ? error.message : String(error);

export class Updates {
  #updater: AppUpdater | null = null;
  #ready: Held | null = null;
  /** On a Mac Squirrel takes it from the app, and may refuse it: until it says that it holds it, it is not offered. */
  #handed: Held | null = null;
  #looks: Promise<Looked> | null = null;
  #failed = false;
  /** `changed` hears of the version that is ready, and of none where that is gone again. `leaves` hears that the windows are about to close for it. */
  constructor(private readonly env: Env, private readonly log: (line: string) => void, private readonly changed: (version: string | null) => void, private readonly leaves: () => void) {}

  get ready(): string | null { return this.#ready?.version ?? null; }
  /** Whether this copy replaces itself at all. */
  get isOn(): boolean { return this.#updater !== null; }

  async begin(): Promise<void> {
    const read = (name: string): string | null => { try { return readFileSync(join(process.resourcesPath, name), "utf8").trim(); } catch { return null; } };
    const writable = (folder: string): boolean => { try { accessSync(folder, constants.W_OK | constants.X_OK); return true; } catch { return false; } };
    const how = wayOf({ packaged: app.isPackaged, env: this.env, platform: process.platform, hasFeed: read("app-update.yml") !== null, linuxPackage: read("package-type"), execPath: process.execPath, writable });
    if ("off" in how) { this.log(`The app does not update itself: ${how.off}.`); return; }
    const lib = await import("electron-updater");
    // its own way with a .deb asks a second time after somebody said no, and repairs what was not broken
    class Deb extends lib.DebUpdater {
      protected override doInstall({ isForceRunAfter }: { isForceRunAfter: boolean }): boolean {
        const file = this.installerPath;
        try {
          if (file == null) throw new Error("Nothing was downloaded to install");
          this.runCommandWithSudoIfNeeded(debCommand(file, !this.isRunningAsRoot()));
        } catch (error) { this.dispatchError(error instanceof Error ? error : new Error(String(error))); return false; }
        if (isForceRunAfter) app.relaunch();
        return true;
      }
    }
    const updater = this.#updater = how.way === "deb" ? new Deb() : how.way === "appimage" ? new lib.AppImageUpdater() : lib.autoUpdater;
    updater.autoDownload = false;
    updater.allowDowngrade = false;
    // a question for a password comes only to whoever asked for the update
    updater.autoInstallOnAppQuit = how.way !== "deb";
    updater.on("error", (error) => { this.#failed = true; this.#handed = null; this.log(`Update: ${why(error)}`); this.#look(); });
    updater.on("update-downloaded", ({ version, downloadedFile: file }: UpdateDownloadedEvent) => {
      this.#failed = false;
      this.log(`Update ${version} is here.`);
      if (process.platform === "darwin") this.#handed = { version, file }; else this.#set({ version, file });
    });
    if (process.platform === "darwin") {
      squirrel.on("update-downloaded", () => { if (this.#handed) this.#set(this.#handed); this.#handed = null; });
      // a Mac closes the windows first, and only then says that the app quits
      squirrel.on("before-quit-for-update", this.leaves);
    }
    setTimeout(() => { void this.look(); }, FIRST_MS);
    setInterval(() => { void this.look(); }, EVERY_MS);
  }

  /** Looks for a newer one and fetches it. One look at a time: whoever asks meanwhile hears of the same. */
  look(): Promise<Looked> {
    const updater = this.#updater;
    if (!updater) return Promise.resolve("failed");
    return this.#looks ??= (async (): Promise<Looked> => {
      try {
        const found = await updater.checkForUpdates();
        if (!found?.isUpdateAvailable) return "newest";
        this.#look();
        // the one that is here would be handed over once more
        if (this.#failed || (this.#handed ?? this.#ready)?.version !== found.updateInfo.version) updater.downloadUpdate(found.cancellationToken).catch(() => { /* the event says so */ });
        return "held";
      } catch (error) { this.log(`Update: ${why(error)}`); return "failed"; }
    })().finally(() => { this.#looks = null; });
  }

  /** Replaces the app and opens it again. Where a .deb is not installed after all, as nobody gave a password, the app stays. */
  install(): void {
    this.#look();
    if (this.#ready) this.#updater?.quitAndInstall();
  }

  /** A later download that fails empties the folder of this one with it. */
  #look(): void { if (this.#ready && !existsSync(this.#ready.file)) this.#set(null); }
  #set(held: Held | null): void { const before = this.ready; this.#ready = held; if (this.ready !== before) this.changed(this.ready); }
}
