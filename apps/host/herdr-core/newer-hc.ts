import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hcVersion } from "./discovery.ts";

type Env = Record<string, string | undefined>;

const VERSION_TIMEOUT_MS = 10_000;

/**
 * Whether the hc the desktop app's next start of its core runs is newer than the one running (`running`, its hello's
 * version): the one the app staged in `<bin>.next` (apps/desktop/src/children.ts installCore), else its own copy
 * (OVIS_HC_BIN). The running core keeps its hc until it stops; Settings says so. Only the desktop app's server
 * (OVIS_HC_BIN_BUNDLED) has such a copy.
 */
export async function newerHcWaiting(running: string, env: Env, _hcEnv: Env = env): Promise<boolean> {
  const own = env["OVIS_HC_BIN_BUNDLED"] === "1" ? env["OVIS_HC_BIN"] : undefined;
  if (!own) return false;
  const staged = join(`${dirname(own)}.next`, basename(own));
  const next = await hcVersion(existsSync(staged) ? staged : own, env, VERSION_TIMEOUT_MS);
  return next !== null && newer(next, running);
}

/** whether hc version `a` (as `hc --version` names it: 0.1.23) is later than `b` */
function newer(a: string, b: string): boolean {
  const parts = (version: string) => version.split(/[^0-9]/).slice(0, 3).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
