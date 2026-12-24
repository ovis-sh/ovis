import { paneStorageId } from "../../../packages/protocol/machines.ts";
import type { PreferencesChange, SharedPreferences } from "../../../packages/protocol/preferences.ts";

/** What all devices share of a pane stays with it where herdr gives it another id. Whatever was kept under that id was of a pane that is gone. */
export function carryMoved(kept: { get(): SharedPreferences; set(change: PreferencesChange): unknown }, pc: string, from: string, to: string): void {
  const muted = kept.get().muted_panes ?? [], [before, after] = [paneStorageId(pc, from), paneStorageId(pc, to)];
  if (from !== to && (muted.includes(before) || muted.includes(after))) kept.set({ settings: {}, muted_panes: muted.filter((key) => key !== after).map((key) => key === before ? after : key) });
}
