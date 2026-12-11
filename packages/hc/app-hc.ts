/**
 * Where the desktop app keeps its copies of hc. Each hc it bundles goes whole (its exe, and on Windows the ConPTY beside
 * it in `conpty\`) into a folder of its own in `<userData>/bin`, named `hc-<version>-<sha8>`, which nothing moves,
 * changes or deletes afterwards: a core, a holder or an `hc server start` running from it keeps every file it may load.
 * `bin/hc-current` names the set the app's next start of a core runs, written whole aside, then renamed into place.
 * Before it, the app kept one copy in `bin` itself (`bin/herdr-core`, `bin/conpty`): that one is used, and left as it
 * is, while no set is named. The uninstallers, which cannot import this, find the hc the same way (before-remove.sh
 * app_hc, stop-ovis-core.ps1; app-session.test.ts holds them to it).
 */
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** the file in the desktop app's `bin` folder naming the hc set its next start of a core runs */
export const HC_POINTER = "hc-current";

/** the name of one hc set's folder in `bin` (hc-<version>-<first 8 hex digits of its hc's sha256>), as hc-current names it */
export const HC_SET_NAME = /^hc-[A-Za-z0-9._-]{1,80}$/;

/** The hc the desktop app's next start of its core runs, in its `bin` folder (`exe` its file name), or null where it has none. */
export function selectedHc(bin: string, exe: string): string | null {
  const name = selectedSet(bin);
  if (name !== null && isFile(join(bin, name, exe))) return join(bin, name, exe);
  return isFile(join(bin, exe)) ? join(bin, exe) : null;
}

function selectedSet(bin: string): string | null {
  try {
    const name = readFileSync(join(bin, HC_POINTER), "utf8").replace(/\n+$/, "");
    return HC_SET_NAME.test(name) && name !== "hc-." && !name.includes("..") ? name : null;
  } catch { return null; }
}

/** Names `name` in hc-current for the next start, written whole aside then renamed into place: a failed write leaves the one before. */
export function selectHc(bin: string, name: string): void {
  const aside = join(bin, `${HC_POINTER}.new`);
  writeFileSync(aside, `${name}\n`);
  renameSync(aside, join(bin, HC_POINTER));
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}
