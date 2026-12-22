import { join } from "node:path";

import type { MachineEvent } from "../../../../packages/protocol/machines.ts";
import { isJsonObject } from "../../platform/http.ts";
import { readStateDocument, writeStateDocument } from "../../platform/state-document.ts";
import type { PreferenceStore } from "../preferences.ts";
import { PaneMutes, type MuteRow } from "./pane-mutes.ts";

/**
 * The mutes of `preferences` kept on their panes (pane-mutes.ts). The terminals are in a file of their own beside
 * muted-panes.json, which a release from before them leaves alone; without it the next roster names them anew.
 */
export function keepPaneMutes(stateDir: string, preferences: PreferenceStore) {
  const path = join(stateDir, "muted-terminals.json");
  const mutes = new PaneMutes({
    muted: () => preferences.get().muted_panes ?? [],
    mute: (keys) => { preferences.set({ settings: {}, muted_panes: keys }); },
    terminals: () => {
      try {
        const read = readStateDocument(path);
        const kept = read.kind === "json" && isJsonObject(read.value) ? read.value["terminals"] : undefined;
        return isJsonObject(kept) ? Object.fromEntries(Object.entries(kept).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")) : {};
      } catch (error) { console.warn(`Cannot read ${path}:`, error); return {}; }
    },
    keep: (terminals) => {
      try { writeStateDocument(path, `${JSON.stringify({ terminals }, null, 2)}\n`, false); return true; }
      catch (error) { console.warn(`Cannot save ${path}:`, error); return false; }
    },
  });
  return {
    roster: (machineId: string, panes: readonly MuteRow[], askedAt?: number) => { mutes.roster(machineId, panes, askedAt); },
    resetLocal: () => { mutes.resetLocal(); },
    heard: (event: MachineEvent) => { mutes.heard(event); },
    stop: preferences.subscribe(() => { mutes.changed(Date.now()); }),
  };
}
