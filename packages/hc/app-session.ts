/**
 * The desktop app's own hc session, and the one rule about it every part of Ovis follows: the app starts its core on
 * this session (apps/desktop/src/children.ts), nothing else uses it, so a core there is the app's and a core on any
 * other session is not. Its socket is where hc puts that session's socket by default (core-socket.ts sessionSocket):
 * an HC_SOCKET or a socket in hc's config, which could name another session's core, is never taken for it.
 * The uninstallers, which cannot import this, name the same session and socket (app-session.test.ts holds them to it).
 */
import { sessionSocket, type CoreSocketOptions } from "./core-socket.ts";

export const APP_SESSION = "ovis";

/** whether a core on hc session `session` is the desktop app's */
export const appOwnsSession = (session: string): boolean => session === APP_SESSION;

/** the socket (the pipe on Windows) of the app's session, whatever HC_SOCKET, HC_SESSION or hc's config name */
export const appSessionSocket = (options: CoreSocketOptions = {}): string => sessionSocket(APP_SESSION, options);
