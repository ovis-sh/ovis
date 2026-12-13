import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { processStartIdentity } from "../platform/process-start.ts";
import { privateStateRefusal, writePrivateBytes } from "../platform/private-state.ts";
import { launchFolder, privateFolder, serverSocket, SOCKET_NAME } from "./codex-server-wire.ts";

const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** A restart may reconnect to the same running TUI, never to a socket named by argv alone.
 * The record stores only a digest. The current thread always comes from the live server and viewer. */
export function launchRecord(stateDir: string, pane: string, pid: number, socket: string) {
  const dir = dirname(socket);
  const backend = join(dir, SOCKET_NAME);
  const fingerprint = () => {
    const birth = processStartIdentity(pid);
    if (birth === null || !launchFolder(dir) || privateFolder(dir) !== dir || !serverSocket(socket) || !serverSocket(backend)) return null;
    try {
      const files = [join(dir, "launch"), backend, socket].map((path) => {
        const { dev, ino, ctimeNs } = statSync(path, { bigint: true });
        return `${dev}:${ino}:${ctimeNs}`;
      });
      return digest([pane, pid, birth, socket, files]);
    } catch { return null; }
  };
  const value = fingerprint();
  if (value === null) return null;
  const path = join(stateDir, "codex-launches", digest([pane]));
  const matches = () => {
    try {
      const file = lstatSync(path);
      return file.isFile() && file.uid === process.getuid?.() && (file.mode & 0o777) === 0o600
        && file.size === value.length && !privateStateRefusal(path, process.platform, process.getuid?.(), false)
        && readFileSync(path, "utf8") === value;
    } catch { return false; }
  };
  return {
    matches,
    live: () => value === fingerprint(),
    save() {
      try {
        if (!matches() && !privateStateRefusal(path, process.platform, process.getuid?.(), false)) writePrivateBytes(path, Buffer.from(value));
      } catch { /* An unwritable state folder disables recovery, not the live conversation. */ }
    },
    remove() {
      try { if (matches()) unlinkSync(path); } catch { /* A retired socket and process cannot match again. */ }
    },
  };
}
