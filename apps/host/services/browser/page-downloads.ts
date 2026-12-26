/**
 * What the pages of a browser save. Chrome would ask some of it on the screen of the PC, where nobody sees it, and says nothing
 * of the rest. So it puts each file under a name of its own into the folder that the PC has for downloads, and there that gets the
 * name it came with, or one beside it where that is taken. A page begins only so many between two things that somebody does
 * there, and none may be larger than so much. Nothing opens a file, and nothing runs one.
 */
import { readFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, parse, sep } from "node:path";
import { nameFor } from "../../../../next/server/upload.ts";
import type { Chrome } from "./page-frames.ts";

/** What a page has done that no picture shows, for one line to say. */
export interface PageNote {
  /** another one for each thing */
  readonly id: string;
  /** It is `saving` a file, has `saved` it or has not (`unsaved`), as that is too `large` or its files were too `many` at once; or it opened too many `windows`. */
  readonly kind: "saving" | "saved" | "unsaved" | "large" | "many" | "windows";
  readonly name?: string;
  /** where a file is by now, as somebody at that PC writes it */
  readonly path?: string;
  /** what it was too much for: so many bytes, files or windows */
  readonly most?: number;
}

/** A page that saves files, for as long as it is open. */
export interface Saves {
  /** the profile of its own that it is on, if it has one */
  readonly context: string | undefined;
  /** It begins one more, and is told how many that are since somebody did something there. */
  begins(): number;
  notes(note: Omit<PageNote, "id">): void;
}

const MOST_BYTES = 2 * 1024 ** 3, MOST_FILES = 10;
/** So long nothing may come of one, for which the browser stays though its page is closed. */
const STILL_MS = 2 * 60_000;

/** The PC's own folder for downloads: a desktop on Linux may have another name for it, in the language of whoever has the PC. */
export function downloadsFolder(): string {
  const home = homedir();
  let said = "";
  try { said = readFileSync(join(process.env["XDG_CONFIG_HOME"] || join(home, ".config"), "user-dirs.dirs"), "utf8"); } catch { /* it has the usual one */ }
  const [, its, path = "Downloads"] = /^XDG_DOWNLOAD_DIR="(\$HOME)?(\/[^"]*)"/m.exec(said) ?? [undefined, "$HOME"];
  return its ? join(home, path) : path;
}

const shown = (path: string): string => process.platform !== "win32" && path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path;

interface Coming { readonly name: string; readonly page: Saves | undefined; readonly over: () => void; still?: ReturnType<typeof setTimeout>; stopped?: Pick<PageNote, "kind" | "most"> }

export class Downloads {
  private readonly coming = new Map<string, Coming>();

  constructor(private readonly chrome: Chrome, private readonly folder: string, /** has the browser stay until what it returns is called */ private readonly holds: () => () => void) {
    chrome.on("Browser.downloadProgress", ({ guid, state, receivedBytes, totalBytes }) => {
      const id = guid as string, one = this.coming.get(id);
      if (!one) return;
      if (state !== "inProgress") void this.ends(id, one, state === "completed");
      else if (Math.max(receivedBytes as number, totalBytes as number) > MOST_BYTES) this.stops(id, one, { kind: "large", most: MOST_BYTES });
      else this.waits(id, one);
    });
  }

  /** Has the browser save them here, or a profile of its own in it. */
  async takes(browserContextId?: string): Promise<void> {
    await this.chrome.call("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: this.folder, eventsEnabled: true, ...(browserContextId !== undefined && { browserContextId }) });
  }

  /** Chrome tells of one twice: first as the page's or as that of a frame in it, and then as the browser's. */
  begins({ guid, suggestedFilename }: Record<string, unknown>, page: Saves | undefined): void {
    const id = guid as string;
    if (this.coming.has(id)) return;
    const one: Coming = { name: nameFor(suggestedFilename as string), page, over: this.holds() };
    this.coming.set(id, one);
    if (page && page.begins() > MOST_FILES) return this.stops(id, one, { kind: "many", most: MOST_FILES });
    page?.notes({ kind: "saving", name: one.name });
    this.waits(id, one);
  }

  /** The browser is gone, and with it what was on its way. */
  drops(): void { for (const [id, one] of [...this.coming]) void this.ends(id, one, false); }

  private waits(id: string, one: Coming): void {
    clearTimeout(one.still);
    one.still = setTimeout(() => this.stops(id, one, { kind: "unsaved" }), STILL_MS).unref();
  }

  private stops(guid: string, one: Coming, why: NonNullable<Coming["stopped"]>): void {
    if (one.stopped) return;
    one.stopped = why;
    clearTimeout(one.still);
    // that it is over by this is told as any other end
    void this.chrome.call("Browser.cancelDownload", { guid, ...(one.page?.context !== undefined && { browserContextId: one.page.context }) }).catch(() => undefined);
  }

  private async ends(id: string, one: Coming, whole: boolean): Promise<void> {
    const { name, page, over, still, stopped = { kind: "unsaved" } } = one, own = join(this.folder, id);
    this.coming.delete(id);
    clearTimeout(still);
    // on a full disk Chrome leaves what it has of it
    if (!whole) await rm(`${own}.crdownload`, { force: true }).catch(() => undefined);
    // where it cannot have its name it keeps the one it has
    const path = whole ? await this.names(own, name).catch(() => own) : undefined;
    page?.notes(path === undefined ? { ...stopped, name } : { kind: "saved", name: basename(path), path: shown(path) });
    over();
  }

  /** Gives it that name, or one with a number where there is such a file: nothing that is there is written over. */
  private async names(own: string, name: string): Promise<string> {
    const { name: before, ext } = parse(name);
    for (let n = 0; ; n++) {
      const path = join(this.folder, `${before}${n ? ` (${n})` : ""}${ext}`);
      // an empty file holds the name until it has it
      try { await (await open(path, "wx")).close(); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
      try { await rename(own, path); } catch (error) { await rm(path, { force: true }); throw error; }
      return path;
    }
  }
}
