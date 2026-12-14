/** The authorized machine event document, shared by SSE and the terminal WebSocket. */
import type { DevicePairedEvent, DevicePairedSeenEvent, DeviceRemovedEvent, PendingRedemptionsEvent, Machine, MachineEvent, RelayPairingsEvent, RemotePairingsEvent } from "../../../../packages/protocol/machines.ts";
import type { AgentRowTokens } from "../../../../packages/protocol/pane-tokens.ts";
import type { SharedPreferences } from "../../../../packages/protocol/preferences.ts";
import type { SeenFinish } from "../../../../packages/protocol/seen.ts";
import type { OmarchyTheme } from "../../../../packages/protocol/omarchy-theme.ts";
import type { hiddenEvents } from "../../fork/services/hidden-events.ts";
import type { MachineManager } from "./machines.ts";
import { decidedRowTokens, reportedTokenValues, snapshotWithoutHiddenTokens, withoutHiddenTokens } from "../../herdr-host/herdr-sidebar.ts";
import { windowPcId } from "../../../../packages/protocol/machines.ts";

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
  /** Bound to this browser's device address at admission, never another PC's theme. */
  omarchyTheme?: { get(): OmarchyTheme | null; subscribe(listener: (theme: OmarchyTheme | null) => void): () => void };
  /** Bound to this browser's device address at admission: POST /api/machines/open reaches only the windows on the device that asks. */
  open?: { subscribe(listener: (event: MachineEvent) => void): () => void };
  /** A page nobody sees takes only what an in-app alert reads (server/hidden-events.ts). */
  background?: ReturnType<typeof hiddenEvents>;
  /**
   * PCs this document never names: for anyone but the desktop app's own window, the account PCs that window opened
   * (MachineManager.ownWindowDrives). Its rows and their messages are left out.
   */
  hidden?: (machineId: string) => boolean;
}

/** The desktop window's private PCs stay hidden across roster reads, SSE, and terminal subscriptions.
 * Recheck on every event. The window may open or close a tunnel after the subscription begins. */
export function machineVisibility(manager: Pick<MachineManager, "ownWindowDrives">, windowCredential: boolean): Pick<MachineEventDocument, "hidden"> {
  return windowCredential ? {} : { hidden: (id) => manager.ownWindowDrives(id) };
}

/** Initial documents and subsequent invalidations use exactly the same redaction on either transport. */
export function subscribeMachineEvents({ manager, preferences, herdrSidebar, seen, pairings, omarchyTheme, open, hidden, background }: MachineEventDocument, send: (event: MachineEvent) => void): () => void {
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
    const sendRoster = (all: Machine[], force = false) => {
      const machines = shownPairings(hidden ? all.filter((machine) => !hidden(machine.id)) : all);
      roster = machines;
      if (background && !background.sendsRoster(machines, force)) return;
      const shown = withoutHiddenTokens(rows, machines);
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
      if (background && !background.sendsMessage(event)) return;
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
    if (herdrSidebar) stops.push(herdrSidebar.subscribe((next) => { rows = next; if (roster) sendRoster(manager.list(), true); else sendSidebar(reported); }));
    if (seen) {
      // a PC hidden from this caller is told nothing of, its read receipts included
      const shown = (finish: SeenFinish): boolean => !hidden?.(finish.pc);
      tell({ type: "seen", finishes: seen.list().filter(shown) });
      stops.push(seen.subscribe((finish) => { if (shown(finish)) tell({ type: "seen", finishes: [finish] }); }));
    }
    if (omarchyTheme) {
      const sendTheme = (theme: OmarchyTheme | null) => tell({ type: "omarchy-theme", theme });
      stops.push(omarchyTheme.subscribe(sendTheme));
      sendTheme(omarchyTheme.get());
    }
    if (pairings) stops.push(pairings.subscribe(tell));
    if (open) stops.push(open.subscribe((event) => { if (!("machine_id" in event && hidden?.(event.machine_id))) tell(event); }));
    return stop;
  } catch (error) { stop(); throw error; }
}
