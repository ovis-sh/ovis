import { statSync } from "node:fs";
import { join } from "node:path";

/** the file in the desktop app's `bin` folder naming the hc set its next start of a core runs */
export const HC_POINTER = "hc-current";

/** the name of one hc set's folder in `bin` (hc-<version>-<first 8 hex digits of its hc's sha256>), as hc-current names it */
export const HC_SET_NAME = /^hc-[A-Za-z0-9._-]{1,80}$/;

/** The hc the desktop app's next start of its core runs, in its `bin` folder (`exe` its file name), or null where it has none. */
export function selectedHc(bin: string, exe: string): string | null {
  const flat = join(bin, exe);
  try { return statSync(flat).isFile() ? flat : null; } catch { return null; }
}
