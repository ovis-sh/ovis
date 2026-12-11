/**
 * Which hc session the desktop app runs its core on. A new install takes hc's shared session (SHARED_SESSION), so the
 * terminals hc's command line and the Herdr app open there show in Ovis from its first start. An install from before
 * keeps the app's own session (APP_SESSION) until Settings → Runtime switches it (switchSession). The choice is kept in
 * `<userData>/core-session`, apart from the record of the session a launch did start its core on (hc-session,
 * packages/hc/app-session.ts), which the uninstallers read. A switch never stops a core: the session it leaves keeps
 * its terminals running, and Settings offers the way back while a core is there.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_SESSION, APP_SESSION_FILE, SHARED_SESSION, appCore, readAppSession } from "../../../packages/hc/app-session.ts";
import { runProcess, withoutInherited } from "../../../packages/protocol/desktop-process.ts";

type Env = Record<string, string | undefined>;
export type Choice = typeof APP_SESSION | typeof SHARED_SESSION;

/** the file in the app's data folder that names the session this install chose */
export const CHOICE_FILE = "core-session";

function readChoice(file: string): Choice | null {
  try {
    const text = readFileSync(file, "utf8").trim();
    return text === APP_SESSION || text === SHARED_SESSION ? text : null;
  } catch { return null; }
}

/** Keeps `choice` as this install's, written aside and renamed into place: a failed write throws and leaves the old one. */
export function saveChoice(userData: string, choice: Choice): void {
  mkdirSync(userData, { recursive: true });
  const file = join(userData, CHOICE_FILE);
  writeFileSync(`${file}.tmp`, `${choice}\n`);
  renameSync(`${file}.tmp`, file);
}

/**
 * The session this install chose, chosen and kept on its first launch: an install from before (any record of a launch,
 * whatever session it names, as a launch once overridden with HC_SESSION recorded that run, or a copy of hc from before
 * records) stays on the app's own session; a new one takes the shared session.
 */
export function chosenSession(userData: string): Choice {
  const kept = readChoice(join(userData, CHOICE_FILE));
  if (kept !== null) return kept;
  const before = readAppSession(join(userData, APP_SESSION_FILE)) !== null || existsSync(join(userData, "bin"));
  const choice = before ? APP_SESSION : SHARED_SESSION;
  saveChoice(userData, choice);
  return choice;
}

/**
 * The session the app's core runs on in `env` (HC_SESSION when it names one), and what Settings offers: the shared
 * session to an install on the app's own, the way back while a core still answers on the app's own session (its
 * terminals run on there), nothing where HC_SESSION decides.
 */
export function sessionState(env: Env, userData: string, platform: NodeJS.Platform = process.platform): { session: string; offer: "shared" | "own" | null } {
  const chosen = chosenSession(userData);
  const named = env["HC_SESSION"]?.trim();
  if (named) return { session: named, offer: null };
  if (chosen === APP_SESSION) return { session: chosen, offer: "shared" };
  const own = appCore({ ...env, HC_SESSION: APP_SESSION }, APP_SESSION, platform);
  return { session: chosen, offer: own.kind === "none" ? null : "own" };
}

/** Whether this app's server may serve a session's core: S3's lock on it free (core-lock.ts), or why not. */
export type Probe = { free: true } | { free: false; message: string };

/**
 * Asks S3's own lock (`ovis-server core-free`, apps/host/herdr-core/core-free.ts) whether a server may serve the core
 * hc in `env` reaches, taken and let go of at once, so nothing stops for a session another Ovis serves. `command` is
 * the server binary and its entry. Anything but a plain yes or no is a no, with what it said.
 */
export async function probeCore(command: readonly string[], env: Env): Promise<Probe> {
  const [program, args] = withoutInherited(command[0]!, command.slice(1));
  const { code, output } = await runProcess(program, args, env, null, 30_000);
  if (code === 0) return { free: true };
  return { free: false, message: output.trim() || `the herdr-core lock could not be checked (exit ${code ?? "on its timeout"})` };
}

/** What the switch asks of the app: its server stopped (its core and terminals run on), and started on a session. */
export interface SwitchSteps {
  probe(session: Choice): Promise<Probe>;
  stopServer(): Promise<void>;
  /** the app's core and server started on `session`: null once its server serves, else why not */
  launch(session: Choice): Promise<string | null>;
  /** the app started again on `session`, the one it had, once the switch was refused for `refusal` */
  restore(session: Choice, refusal: string): Promise<void>;
}

export type SwitchResult = { switched: true } | { switched: false; refusal: string };

/**
 * Moves the app from session `from` to `to`, stopping no core: the target is probed first, and a target another Ovis
 * serves changes nothing. Only once the app's server serves the target is the choice saved; a target that refuses
 * after all, or a choice that cannot be saved, starts the app again on `from`, its choice as it was.
 */
export async function switchSession(userData: string, from: Choice, to: Choice, steps: SwitchSteps): Promise<SwitchResult> {
  const probe = await steps.probe(to);
  if (!probe.free) return { switched: false, refusal: probe.message };
  await steps.stopServer();
  const refused = await steps.launch(to);
  if (refused !== null) {
    await steps.restore(from, refused);
    return { switched: false, refusal: refused };
  }
  try {
    saveChoice(userData, to);
    return { switched: true };
  } catch (error) {
    const refusal = `the choice could not be saved (${error instanceof Error ? error.message : String(error)})`;
    await steps.stopServer();
    await steps.restore(from, refusal);
    return { switched: false, refusal };
  }
}
