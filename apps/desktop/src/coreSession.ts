/**
 * Which hc session the desktop app runs its core on. A new install takes hc's shared session (SHARED_SESSION), so the
 * terminals hc's command line and the Herdr app open there show in Ovis from its first start. An install from before
 * keeps the app's own session (APP_SESSION) until Settings → Runtime moves it (switchToShared). The choice is kept in
 * `<userData>/core-session`, apart from the record of the session a launch did start its core on (hc-session,
 * packages/hc/app-session.ts), which the uninstallers read.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_SESSION, APP_SESSION_FILE, SHARED_SESSION, appCore, readAppRecord, readAppSession, removableAddress } from "../../../packages/hc/app-session.ts";
import { runProcess } from "../../../packages/protocol/desktop-process.ts";

type Env = Record<string, string | undefined>;
type Choice = typeof APP_SESSION | typeof SHARED_SESSION;

/** the file in the app's data folder that names the session this install chose */
export const CHOICE_FILE = "core-session";

function readChoice(file: string): Choice | null {
  try {
    const text = readFileSync(file, "utf8").trim();
    return text === APP_SESSION || text === SHARED_SESSION ? text : null;
  } catch { return null; }
}

function writeChoice(userData: string, choice: Choice): void {
  mkdirSync(userData, { recursive: true });
  const file = join(userData, CHOICE_FILE);
  writeFileSync(`${file}.tmp`, `${choice}\n`);
  renameSync(`${file}.tmp`, file);
}

/**
 * The session this install chose, chosen and kept on its first launch: an install from before (it recorded a session
 * other than the shared one, or keeps a copy of hc from before records) stays on the app's own session; a new one takes
 * the shared session.
 */
export function chosenSession(userData: string): Choice {
  const kept = readChoice(join(userData, CHOICE_FILE));
  if (kept !== null) return kept;
  const recorded = readAppSession(join(userData, APP_SESSION_FILE));
  const before = recorded === null ? existsSync(join(userData, "bin")) : recorded !== SHARED_SESSION;
  const choice = before ? APP_SESSION : SHARED_SESSION;
  writeChoice(userData, choice);
  return choice;
}

/** the session the app's core runs on in `env` (HC_SESSION when it names one), and whether Settings offers the switch to the shared one */
export function sessionState(env: Env, userData: string): { session: string; offered: boolean } {
  const chosen = chosenSession(userData);
  const named = env["HC_SESSION"]?.trim();
  return { session: named || chosen, offered: !named && chosen === APP_SESSION };
}

/** What the switch does with the core of the app's own session: nothing runs there, stop the one at `socket`, or leave it and stay (`refused`, and why). */
export type OwnCore = { kind: "none" } | { kind: "stop"; socket: string } | { kind: "refused"; reason: string };

/**
 * The core of the app's own session where hc in `env` reaches it, as the switch may stop it: only one positively the
 * app's, by the same rule as its uninstallers (before-remove.sh, stop-ovis-core.ps1). On Linux the one listener there
 * must serve that session by its own environment (app-session.ts appCore); elsewhere the session behind an address
 * cannot be read, and the address the app recorded for its core decides. Either way that address is the one recorded.
 */
export function ownCore(env: Env, userData: string, platform: NodeJS.Platform = process.platform): OwnCore {
  const at = { ...env, HC_SESSION: APP_SESSION };
  const found = appCore(at, APP_SESSION, platform);
  if (found.kind === "none") return { kind: "none" };
  if (found.kind === "unknown" && platform === "linux") return { kind: "refused", reason: found.reason };
  const socket = found.kind === "app" ? found.socket : removableAddress(at, platform);
  const record = readAppRecord(join(userData, APP_SESSION_FILE));
  if (socket === null || record?.session !== APP_SESSION || record.endpoint !== socket) {
    return { kind: "refused", reason: `this install recorded no core of session ${APP_SESSION} at the address it listens on` };
  }
  return { kind: "stop", socket };
}

/**
 * Moves this install to the shared session: the core of the app's own session is stopped with the terminals in it, as
 * hc cannot move a terminal to another session (ownCore says when it may be), and the choice is written. A core the
 * app cannot tell for its own, or one whose stop fails, keeps running, and the install stays where it was.
 */
export async function switchToShared(hc: string, env: Env, userData: string): Promise<{ switched: true } | { switched: false; reason: string }> {
  const own = ownCore(env, userData);
  switch (own.kind) {
    case "refused":
      return { switched: false, reason: own.reason };
    case "stop": {
      const { code, output } = await runProcess(hc, ["server", "stop"], { ...env, HC_SESSION: APP_SESSION, HC_SOCKET: own.socket }, null, 30_000);
      if (code !== 0) return { switched: false, reason: `hc server stop exited ${code ?? "on its timeout"}: ${output.trim()}` };
      break;
    }
    case "none":
      break;
  }
  writeChoice(userData, SHARED_SESSION);
  return { switched: true };
}
