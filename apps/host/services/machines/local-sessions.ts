/**
 * The herdr sessions of this PC that a `session` PC serves (MachineManager.addLocalSession): how they are found, on herdr
 * and on herdr-core, which one this server serves itself, what an added one must be, and which runtime holds its panes
 * before each connection. herdr's session `<name>` and herdr-core's session `<name>` are one session (coreSessionOf).
 */
import type { LocalHerdrSession, LocalSession, Machine } from "../../../../packages/protocol/machines.ts";
import { runningCoreSessions, sessionSocket } from "../../../../packages/hc/core-socket.ts";
import { sameSocket } from "../../../../packages/hc/test-session.ts";
import { sessionCoreStatus, startSessionBridge } from "../../herdr-core/machine-bridge.ts";
import { heldCoreEndpoint, herdrSocketBeforeCore } from "../../herdr-core/runtime.ts";
import { chosenHerdrSocketStatus, discoverPinnableHerdrSessions, herdrSessionSocket, testHerdrSession, validHerdrSocket } from "../../herdr-host/herdr-discovery.ts";
import { herdrSocketPath } from "../../herdr/channel.ts";
import { coreSessionOf, LocalSessionError, type LocalSessions } from "./machines-parts.ts";

/** This PC's own: discovery, the core's lock, and what this server serves. */
export function localSessions(stateDir: string): LocalSessions {
  return {
    start: (pc, signal) => startSessionBridge(pc, stateDir, signal), status: (socket) => chosenHerdrSocketStatus(socket), find: async () => (await discoverPinnableHerdrSessions()).sessions,
    cores: () => runningCoreSessions(), coreSocket: (session) => sessionSocket(session), coreStatus: (socket) => sessionCoreStatus(socket), herdrSocket: (session) => herdrSessionSocket(session),
    // a server holding a core serves herdr-core: HERDR_SOCKET names its adapter, so the herdr it was started for is named
    served: () => {
      const core = heldCoreEndpoint();
      return core !== null ? { herdr: herdrSocketBeforeCore(), core } : { herdr: herdrSocketPath(), core: null };
    },
  };
}

/**
 * Whether this server serves that session itself, on either runtime: its herdr socket (on herdr-core, the one it was
 * started for), or the core it holds. One spelling of each (sameSocket): discovery names a socket through its folder's
 * real path, HERDR_SOCKET may not.
 */
function servedHere(sessions: LocalSessions, socket: string, session: string | undefined): boolean {
  const { herdr, core } = sessions.served();
  return (herdr !== null && sameSocket(herdr) === sameSocket(socket)) || (core !== null && sameSocket(core) === sameSocket(sessions.coreSocket(coreSessionOf(session))));
}

/**
 * The sessions running on this PC, one row per session with the runtime that holds its panes (herdr-core while its core
 * answers, as sessionRuntime decides) and the PC that serves it already (`added`), less the one this server serves.
 */
export async function listLocalSessions(sessions: LocalSessions, pcAt: (socket: string) => Machine | undefined): Promise<LocalHerdrSession[]> {
  const [found, cores] = await Promise.all([sessions.find(), sessions.cores()]);
  const rows = new Map<string, LocalHerdrSession>();
  for (const row of found) if (!rows.has(coreSessionOf(row.session))) rows.set(coreSessionOf(row.session), { ...row, runtime: "herdr" });
  // this app's test sessions are no one's to add
  for (const name of cores.filter((core) => !testHerdrSession(core))) {
    const row = rows.get(name);
    if (row) { row.runtime = "herdr-core"; continue; }
    const session = name === "default" ? undefined : name;
    rows.set(name, { socket_path: sessions.herdrSocket(session), ...(session ? { session } : {}), label: session ?? "Default session", runtime: "herdr-core" });
  }
  return [...rows.values()].filter((row) => !servedHere(sessions, row.socket_path, row.session)).map((row) => {
    const added = pcAt(row.socket_path);
    // a PC that served the core keeps serving it, whichever runtime answers now
    return added ? { ...row, added: added.id, ...(added.local_session?.on_core ? { runtime: "herdr-core" as const } : {}) } : row;
  });
}

/**
 * What an added session PC saves, or why it is refused (LocalSessionError). `socket` is the session's herdr socket. Its
 * herdr-core session of the same name must answer with no other Ovis holding it (sessionCoreStatus), `socket` then
 * being where herdr puts that session's or a usable one; else `socket` must be this account's herdr socket, answering
 * now (chosenHerdrSocketStatus). Not the session this server serves, nor one `pcAt` has.
 */
export async function checkLocalSession(sessions: LocalSessions, socket: unknown, pcAt: (socket: string) => Machine | undefined): Promise<LocalSession> {
  if (!validHerdrSocket(socket)) throw new LocalSessionError("invalid", "Choose a herdr session of this PC.");
  const session = /\/sessions\/([a-zA-Z0-9_-]{1,64})\/herdr\.sock$/.exec(socket)?.[1];
  if (servedHere(sessions, socket, session)) throw new LocalSessionError("served", "This Ovis serves that herdr session already: it is this PC.");
  if (pcAt(socket)) throw new LocalSessionError("added", "That herdr session is added already.");
  const core = await sessions.coreStatus(sessions.coreSocket(coreSessionOf(session)));
  if (typeof core === "object") throw new LocalSessionError("held", core.refused);
  // on herdr-core no herdr server need run: the socket is saved only where herdr puts that session's
  const status = core === "usable" && sameSocket(socket) === sameSocket(sessions.herdrSocket(session)) ? "usable" : await sessions.status(socket);
  if (status !== "usable") throw new LocalSessionError(status, status === "gone" ? "That herdr session is not running. Start it with herdr, then add it." : "That herdr session's socket is not one this account can use safely.");
  return { socket_path: socket, label: session ?? "Default session", ...(session ? { session } : {}) };
}

/**
 * The runtime that holds a session PC's panes, asked before each connection: herdr-core's session of that name (what
 * startSessionBridge's `core` takes) while its core answers, where a move put them while herdr keeps running beside it,
 * or once the PC served it (`on_core`): its server then starts a core that is not running, as any server on herdr-core
 * does, never herdr's server in its place. Else herdr's own socket, checked (undefined). Throws what the PC shows:
 * another Ovis holding the core (core-lock.ts), so no server is started to fight for its lock, or herdr's socket gone.
 */
export async function sessionRuntime(sessions: LocalSessions, saved: LocalSession): Promise<{ session: string; socket: string } | undefined> {
  const session = coreSessionOf(saved.session);
  const socket = sessions.coreSocket(session);
  const core = await sessions.coreStatus(socket);
  if (typeof core === "object") throw new Error(core.refused);
  if (core === "usable" || saved.on_core) return { session, socket };
  const status = await sessions.status(saved.socket_path);
  if (status !== "usable") throw new Error(status === "gone" ? "This herdr session is not running. Start it with herdr, and Ovis connects again." : "This herdr session's socket is not one this account can use safely.");
  return undefined;
}
