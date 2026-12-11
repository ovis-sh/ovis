/**
 * The SSH bridges that have advertised the protected channel (bridge-channel.ts), kept apart from the list of PCs so nothing
 * that rewrites that list (a rename, a removal, an older release, another manager's stale copy) can lose one. Each pin is
 * keyed by who the PC is, not by its row here (remotePin): a PC removed and added again, given a new id, or listed by herdr
 * is the same PC. The store only grows: a pin is never cleared by any flow, and every write merges with what is on disk.
 */
import { createHash } from "node:crypto";
import { writePrivateState } from "../../platform/private-state.ts";
import { readStateDocument } from "../../platform/state-document.ts";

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

export class BridgePins {
  constructor(private readonly path: string) {}

  /** Whether `pin` is on disk now. A file that cannot be read as pins throws: it is never taken for none. */
  has(pin: string): boolean { return this.read().has(pin); }

  /**
   * Adds `pin`, durably, before this returns: what is on disk is read again and kept, so another manager's pins survive, and
   * the write is checked by reading it back (a writer racing this one is merged with on the next round). Throws when it
   * cannot be written: nothing that needs the pin goes on.
   */
  add(pin: string): void {
    for (let round = 0; round < 8; round++) {
      const pins = this.read();
      if (pins.has(pin)) return;
      writePrivateState(this.path, { pins: [...pins, pin].sort() });
    }
    throw new Error(`Could not save ${this.path}`);
  }

  private read(): Set<string> {
    const document = readStateDocument(this.path);
    if (document.kind === "missing") return new Set();
    const pins = document.kind === "json" ? (document.value as { pins?: unknown } | null)?.pins : undefined;
    if (!Array.isArray(pins) || !pins.every((pin) => typeof pin === "string")) throw new Error(`${this.path} cannot be read as the PCs' protected connections; fix or remove it`);
    return new Set(pins);
  }
}
