import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { atLeast } from "../services/access/portal.ts";
import { hcVersion } from "./discovery.ts";

type Env = Record<string, string | undefined>;

const VERSION_TIMEOUT_MS = 10_000;

/**
 * Whether the hc the desktop app's next start of its core runs is newer than the one running (`running`, its hello's
 * version): the one the app staged in `<bin>.next` (apps/desktop/src/children.ts installCore), else its own copy
 * (OVIS_HC_BIN). The running core keeps its hc until it stops; Settings says so. Only the desktop app's server
 * (OVIS_HC_BIN_BUNDLED) has such a copy.
 */
export async function newerHcWaiting(running: string, env: Env): Promise<boolean> {
  const own = env["OVIS_HC_BIN_BUNDLED"] === "1" ? env["OVIS_HC_BIN"] : undefined;
  if (!own) return false;
  const staged = join(`${dirname(own)}.next`, basename(own));
  const next = await hcVersion(existsSync(staged) ? staged : own, env, VERSION_TIMEOUT_MS);
  return next !== null && next !== running && atLeast(next, running);
}
