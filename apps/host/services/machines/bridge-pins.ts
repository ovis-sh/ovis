/**
 * The SSH bridges that have advertised the protected channel (bridge-channel.ts), kept apart from the list of PCs so nothing
 * that rewrites that list (a rename, a removal, an older release, another manager's stale copy) can lose one. Each pin is
 * keyed by who the PC is, not by its row here (remotePin): a PC removed and added again, given a new id, or listed by herdr
 * is the same PC. The store only grows, and nothing in it is ever rewritten: each pin is a file of its own in one folder,
 * created once and exclusively, so writers in any number of processes add to it at once and none can drop another's.
 *
 * How long a pin lasts follows from its key: a PC whose host keys could not be read is named by its address, and a PC
 * whose sshd host keys change (a reinstall, a key rotation) is another PC to its pins. Either way a pin is lost, never
 * passed: such a PC is reached as one never seen, by the rule for a first contact (bridge-proof.ts bridgeTransport).
 */
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { syncDirectory } from "../../platform/private-state.ts";

/**
 * Who an SSH PC is, for its pins: the public host keys its sshd answers with, read over the session SSH authenticated
 * against them (the keys known_hosts holds for it), and the login. Without host keys to read (an sshd keeping them
 * elsewhere), the address it was reached at and the login: weaker, since another PC could later answer at that address.
 */
export function remoteIdentity(hostKeys: readonly string[], login: string, address: string): string {
  const keys = [...new Set(hostKeys.map((key) => key.trim()).filter(Boolean))].sort();
  return createHash("sha256").update(keys.length ? `ovis-ssh-pc/1\nkeys\n${login}\n${keys.join("\n")}` : `ovis-ssh-pc/1\naddress\n${login}\n${address}`).digest("hex");
}

/** The pin of one bridge slot of a PC: the PC (remoteIdentity) and the herdr session's socket its registration is named by. */
export function remotePin(identity: string, socketPath: string): string {
  return createHash("sha256").update(`${identity}\n${socketPath}`).digest("hex");
}

const PIN = /^[a-f0-9]{64}$/;

export class BridgePins {
  constructor(private readonly directory: string) {}

  /** Whether `pin` is in the store now. A store that cannot be read throws: it is never taken for none. */
  has(pin: string): boolean {
    try { lstatSync(this.file(pin)); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new Error(`${this.directory} cannot be read as the PCs' protected connections; fix or remove it`, { cause: error });
    }
  }

  /**
   * Adds `pin` before this returns: its file is created exclusively (O_EXCL), flushed, and its folder flushed after it, so
   * a pin another process added meanwhile is simply there already. Throws when it cannot be created: nothing that needs the
   * pin goes on.
   */
  add(pin: string): void {
    const file = this.file(pin);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    let fd: number;
    try { fd = openSync(file, "wx", 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
      throw error;
    }
    try { fsyncSync(fd); } finally { closeSync(fd); }
    syncDirectory(this.directory, process.platform);
  }

  private file(pin: string): string {
    if (!PIN.test(pin)) throw new Error("Invalid bridge pin");
    return join(this.directory, pin);
  }
}
