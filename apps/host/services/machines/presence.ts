import { chmodSync, existsSync, rmSync } from "node:fs";
import { createConnection } from "node:net";

/**
 * A socket at herdr-core's address (apps/host/herdr-core/pipe.ts adapterAddress) that accepts a connection and closes
 * it at once, reading nothing: no protocol is spoken there. herdr-core is answered in this process
 * (apps/host/herdr/wire.ts); the socket stays for what reads the address from outside, an SSH peer that checks a
 * socket is there (`test -S`, its dev:ino as the bridge's socket_id, machines.ts) and a server of the previous
 * version, whose start probes it and refuses while something answers. POSIX only: no peer reads a Windows host's
 * address, and the state folder's lock is what keeps one owner (herdr-core/runtime.ts).
 */
export interface Presence {
  readonly path: string;
  stop: () => void;
}

/** Whether something accepts a connection at `path`; a socket file no one listens on is not. */
function answering(path: string): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const probe = createConnection(path);
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(false);
      else reject(error);
    });
  });
}

export async function holdPresence(path: string): Promise<Presence> {
  if (process.platform === "win32") throw new Error("a presence socket is POSIX only");
  if (existsSync(path)) {
    if (await answering(path)) throw new Error("Another Ovis owns this state directory: the herdr-core socket is still listening");
    rmSync(path, { force: true });
  }
  const listener = Bun.listen<undefined>({ unix: path, socket: { open(socket) { socket.end(); }, data() {} } });
  try { chmodSync(path, 0o600); }
  catch (error) { listener.stop(true); rmSync(path, { force: true }); throw error; }
  return {
    path,
    stop: () => {
      listener.stop(true);
      rmSync(path, { force: true });
    },
  };
}
