/**
 * The herdr-core session a server for a named herdr session serves: the name of that herdr session, so each one keeps
 * a core of its own (docs/runtime-move.md "Which core it moves to"). A server keeps the core it already has: its move
 * journal names the core its move built on, and a server already on herdr-core with no core of that name stays on
 * hc's `default`, where its terminals are.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionSocket } from "../../../packages/hc/core-socket.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { coreSessionOfHerdr } from "../herdr-host/herdr-discovery.ts";

/** A Unix socket path's limit, its closing NUL left out: 104 bytes of sun_path on macOS, 108 on Linux. */
const SOCKET_PATH_MAX = 103;

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * The HC_SESSION to set before the runtime starts, or none: none leaves the core as before (HC_SESSION, HC_SOCKET,
 * hc's settings, else `default`).
 */
export function servedCoreSession(env: Record<string, string | undefined>, stateDir: string, port: number, platform: NodeJS.Platform = process.platform): string | undefined {
  const name = coreSessionOfHerdr(env);
  if (!name) return undefined;
  const socket = sessionSocket(name, { env, platform });
  // a socket hc cannot bind would leave the server with no core: the shared one still binds
  if (platform !== "win32" && Buffer.byteLength(socket) > SOCKET_PATH_MAX) return undefined;
  // a move this server started (waiting, switching, done or interrupted) built on the core its journal names
  const recorded = readJson(join(stateDir, `runtime-move-${port}.json`))?.["core"];
  if (typeof recorded === "string") return recorded === socket ? name : undefined;
  // already on herdr-core before this rule: its terminals are on `default` unless a core of this name exists
  if (readJson(join(stateDir, `runtime-${port}.json`))?.["runtime"] === "herdr-core") {
    const state = join(env["XDG_STATE_HOME"] || join(userHome(env, platform), ".local", "state"), "herdr-core", name);
    return existsSync(state) ? name : undefined;
  }
  return name;
}
