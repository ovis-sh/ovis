/** The authorized machine event document, shared by SSE and the terminal WebSocket. */
import type { DevicePairedEvent, DevicePairedSeenEvent, DeviceRemovedEvent, PendingRedemptionsEvent, Machine, MachineEvent, RelayPairingsEvent, RemotePairingsEvent } from "../../../../packages/protocol/machines.ts";
import type { AgentRowTokens } from "../../../../packages/protocol/pane-tokens.ts";
import type { SharedPreferences } from "../../../../packages/protocol/preferences.ts";
import type { SeenFinish } from "../../../../packages/protocol/seen.ts";
import type { MachineManager } from "./machines.ts";
import { decidedRowTokens, reportedTokenValues, snapshotWithoutHiddenTokens, withoutHiddenTokens } from "../../herdr-host/herdr-sidebar.ts";
import { windowPcId } from "../../../../packages/protocol/machines.ts";
import { isFapTarget } from "../fap/ops.ts";
import { filterFapOwnerOnlyMachines, filterFapOwnerOnlySnapshot, ownerOnlyPaneIds } from "../fap/owner-only-panes.ts";

/** Apply after access filtering: only a viewer who can see the open window tunnel sees it instead of the refusal. */
export function shownPairings(machines: Machine[]): Machine[] {
  if (!machines.some(pc => pc.pairing_refused)) return machines;
  const opened = new Set(machines.filter(pc => pc.state === "connected").map(pc => pc.id));
  return machines.filter(pc => !pc.pairing_refused || !pc.relay || !opened.has(windowPcId(pc.relay.server_id)));
}

export interface MachineEventDocument {
  manager: Pick<MachineManager, "subscribe" | "list">;
  preferences?: { get(): SharedPreferences; subscribe(listener: (preferences: SharedPreferences) => void): () => void } | undefined;
  herdrSidebar?: { get(): AgentRowTokens | null; subscribe(listener: (agents: AgentRowTokens | null) => void): () => void } | undefined;
  seen?: { list(): SeenFinish[]; subscribe(listener: (finish: SeenFinish) => void): () => void } | undefined;
  /** Filtered for the authenticated device and browser at the transport's admission boundary. */
  pairings?: { subscribe(listener: (event: DevicePairedEvent | DevicePairedSeenEvent | DeviceRemovedEvent | RelayPairingsEvent | RemotePairingsEvent | PendingRedemptionsEvent) => void): () => void } | undefined;
  /**
   * PCs this document never names: for anyone but the desktop app's own window, the account PCs that window opened
   * (MachineManager.ownWindowDrives). Its rows and their messages are left out.
   */
  hidden?: (machineId: string) => boolean;
  /** True for `open` / `portal` visitors who must not see `fap_owner_only` panes in rosters, snapshots, or seen records. */
  hideFapOwnerOnly?: boolean;
  /** Optional live check for local owner-only panes (covers freshly launched panes before the next snapshot sweep). */
  isKnownOwnerOnlyPane?: (paneId: string) => boolean;
  /** Optional live set of local owner-only panes for immediate snapshot redaction. */
  ownerOnlyPaneSet?: () => ReadonlySet<string>;
}

/** Initial documents and subsequent invalidations use exactly the same redaction on either transport. */
export function subscribeMachineEvents({ manager, preferences, herdrSidebar, seen, pairings, hidden, hideFapOwnerOnly = false, isKnownOwnerOnlyPane, ownerOnlyPaneSet }: MachineEventDocument, send: (event: MachineEvent) => void): () => void {
  const stops: Array<() => void> = [];
  let active = true;
  let lastRoster: string | null = null;
  const tell = (event: MachineEvent) => { if (active) { lastRoster = null; send(event); } };
  const stop = () => { active = false; for (const off of stops.splice(0)) off(); };
  try {
    let rows = herdrSidebar?.get() ?? null;
    let reported = new Map<string, Set<string>>();
    let roster: Machine[] | undefined;
    let toldSidebar: string | undefined;
    const sendSidebar = (...values: Map<string, Set<string>>[]) => {
      if (!herdrSidebar) return;
      const event = { type: "herdr-sidebar", agents: decidedRowTokens(rows, ...values) } satisfies MachineEvent;
      const encoded = JSON.stringify(event);
      if (encoded === toldSidebar) return;
      toldSidebar = encoded;
      tell(event);
    };
    const hiddenPanesByMachine = new Map<string, Set<string>>();
    const isHiddenPane = (machineId: string, paneId: string): boolean => {
      if (hiddenPanesByMachine.get(machineId)?.has(paneId) === true) return true;
      return machineId === "local" && isKnownOwnerOnlyPane?.(paneId) === true;
    };
    const sendRoster = (all: Machine[]) => {
      const machines = shownPairings(hidden ? all.filter((machine) => !hidden(machine.id)) : all);
      if (hideFapOwnerOnly) {
        hiddenPanesByMachine.clear();
        for (const machine of machines) {
          if (machine.snapshot) hiddenPanesByMachine.set(machine.id, ownerOnlyPaneIds(machine.snapshot));
        }
      }
      roster = machines;
      const shown = hideFapOwnerOnly ? filterFapOwnerOnlyMachines(withoutHiddenTokens(rows, machines), ownerOnlyPaneSet?.()) : withoutHiddenTokens(rows, machines);
      const incoming = reportedTokenValues(shown);
      sendSidebar(reported, incoming);
      reported = incoming;
      const encoded = JSON.stringify(shown);
      if (encoded === lastRoster) return;
      tell({ type: "machines", machines: shown });
      lastRoster = encoded;
    };
    stops.push(manager.subscribe((event) => {
      if (event.type === "machines") { sendRoster(event.machines); return; }
      if ("machine_id" in event && hidden?.(event.machine_id)) return;
      if (hideFapOwnerOnly && event.type === "machine-message") {
        if (event.message.type === "snapshot") {
          hiddenPanesByMachine.set(event.machine_id, ownerOnlyPaneIds(event.message.snapshot));
          const extra = event.machine_id === "local" ? ownerOnlyPaneSet?.() : undefined;
          tell({ ...event, message: { ...event.message, snapshot: filterFapOwnerOnlySnapshot(snapshotWithoutHiddenTokens(rows, event.message.snapshot), extra) } });
          return;
        }
        const msg = event.message as unknown as Record<string, unknown>;
        if (typeof msg["pane_id"] === "string" && isHiddenPane(event.machine_id, msg["pane_id"])) return;
        if (event.message.type === "pane-moved" && (isHiddenPane(event.machine_id, event.message.from) || isHiddenPane(event.machine_id, event.message.to))) return;
      }
      tell(event.type === "machine-message" && event.message.type === "snapshot"
        ? { ...event, message: { ...event.message, snapshot: snapshotWithoutHiddenTokens(rows, event.message.snapshot) } }
        : event);
    }));
    const sendPreferences = (shared: SharedPreferences) => tell({ type: "preferences", preferences: shared });
    if (preferences) {
      stops.push(preferences.subscribe(sendPreferences));
      sendPreferences(preferences.get());
    }
    sendSidebar(reported);
    // the roster read again, not the one last sent: a PC's retry_in_ms is a time left as of the read
    if (herdrSidebar) stops.push(herdrSidebar.subscribe((next) => { rows = next; if (roster) sendRoster(manager.list()); else sendSidebar(reported); }));
    if (seen) {
      // a PC hidden from this caller is told nothing of, its read receipts included; visitors also never see owner-only or FAP receipts
      const shown = (finish: SeenFinish): boolean => {
        if (hidden?.(finish.pc)) return false;
        if (hideFapOwnerOnly && (isFapTarget(finish.pane) || isHiddenPane(finish.pc, finish.pane))) return false;
        return true;
      };
      tell({ type: "seen", finishes: seen.list().filter(shown) });
      stops.push(seen.subscribe((finish) => { if (shown(finish)) tell({ type: "seen", finishes: [finish] }); }));
    }
    if (pairings) stops.push(pairings.subscribe(tell));
    return stop;
  } catch (error) { stop(); throw error; }
}
