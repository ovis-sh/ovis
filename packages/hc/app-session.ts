/**
 * The desktop app's own hc session, and the one rule about it every part of Ovis follows. At each launch the app
 * records the session it starts its core on in `<userData>/hc-session` (APP_SESSION unless HC_SESSION names another,
 * as staging's `ost` does; apps/desktop/src/children.ts coreSession). A core on that recorded session is the app's,
 * unless it is `default`: the shared session is never the app's to stop. Where hc puts a session's socket is
 * core-socket.ts sessionSocket. The uninstallers, which cannot import this, read the file and work out the socket the
 * same way (app-session.test.ts holds them to it).
 */
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { coreSocket, plainSession, sessionSocket } from "./core-socket.ts";
import { sameSocket } from "./test-session.ts";

/** the session the app starts its core on when HC_SESSION names none */
export const APP_SESSION = "ovis";
/** the file in the app's data folder (`<userData>`) that names the session the app last started its core on */
export const APP_SESSION_FILE = "hc-session";

/** Records `session` as the app's in `file` (written whole, then renamed into place); a name hc would not take records none. */
export function writeAppSession(file: string, session: string): void {
  const name = plainSession(session);
  if (name === null) {
    rmSync(file, { force: true });
    return;
  }
  writeFileSync(`${file}.tmp`, `${name}\n`);
  renameSync(`${file}.tmp`, file);
}

/** The session `file` records: its text less trailing newlines, when that is a name hc takes; null otherwise, or when it is not a regular file. */
export function readAppSession(file: string): string | null {
  try {
    if (!statSync(file).isFile()) return null;
    return plainSession(readFileSync(file, "utf8").replace(/\n+$/, ""));
  } catch {
    return null;
  }
}

/** whether a core on hc session `session` is the app's, given the session it recorded (`readAppSession`) */
export const appOwnsSession = (session: string, recorded: string | null): boolean =>
  recorded !== null && plainSession(recorded) !== null && recorded !== "default" && session === recorded;

/** What a running core where hc in an environment reaches is to the app: its own (`app`, at `socket`), none there, or not known to be its own. */
export type AppCore = { kind: "app"; socket: string; identity: string } | { kind: "none" } | { kind: "unknown"; reason: string };

export function appCore(env: Record<string, string | undefined>, recorded: string | null, platform: NodeJS.Platform = process.platform): AppCore {
  const target = coreSocket({ env, platform });
  if (!appOwnsSession(target.session, recorded) || sameSocket(target.path) !== sameSocket(sessionSocket(target.session, { env, platform }))) return { kind: "unknown", reason: "not the app's session" };
  return { kind: "app", socket: target.path, identity: target.path };
}

/**
 * Whether hc in `env` reaches the app's own core, the one the app may update (`hc update --from`) or restart: the
 * session hc names is the one the app recorded in `file` (appOwnsSession), at that session's own socket, not one
 * HC_SOCKET or hc's config points elsewhere. No `file` (a server the app did not start): no core is the app's.
 */
export function reachesAppSession(env: Record<string, string | undefined>, file: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (file === undefined) return false;
  const target = coreSocket({ env, platform });
  return appOwnsSession(target.session, readAppSession(file)) && sameSocket(target.path) === sameSocket(sessionSocket(target.session, { env, platform }));
}
