/**
 * The suite history this server keeps of the PCs the desktop window opens with its sign-in key (RelayDeviceStore.suites):
 * one per PC id and relay key, in a private file of its own. An update reads, changes and writes the file with no await
 * between, so no other write of this process lands inside it. A file that is gone only loses the history: the next
 * connection starts it again from what the PC chooses.
 */
import { readFileSync } from "node:fs";
import type { RelayDevice, RelayDeviceStore } from "../../../../packages/mux/relay-device.ts";
import { writePrivateState } from "../../platform/private-state.ts";

type Kept = Record<string, { readonly key: string; readonly suite: NonNullable<RelayDevice["suite"]> }>;

function readKept(path: string): Kept {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed as Kept : {};
  } catch { return {}; }
}

export function fileSuiteHistory(path: string): NonNullable<RelayDeviceStore["suites"]> {
  return {
    update: async (serverId, serverKey, change) => {
      const kept = readKept(path);
      const entry = kept[serverId];
      const next = change(entry?.key === serverKey && typeof entry.suite?.best === "number" ? entry.suite : undefined);
      if (next !== undefined) writePrivateState(path, { ...kept, [serverId]: { key: serverKey, suite: next } });
    },
  };
}
