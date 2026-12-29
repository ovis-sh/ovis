/**
 * MachineManager's types, constants and small helpers (machines.ts): the runtime's shape, the refusals and the messages
 * the manager shows.
 */
import type { LocalSession, Machine, PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { alertStatus } from "../../../../packages/protocol/notify-policy.ts";
import type { FinishEpochLedger } from "../../panes/finish-epoch-ledger.ts";
import type { RemoteFailures } from "./remote-failures.ts";
import type { MachineBridge } from "../../herdr-core/machine-bridge.ts";
import { addressOrigin, type AddressPcForward } from "./address-pc.ts";
import { type FoundHerdrSession, validHerdrSocket } from "../../herdr-host/herdr-discovery.ts";

/** An address PC's registration in address-pcs.json, or a herdr session PC's in local-sessions.json. */
export type StoredMachine = { id: string; name: string; enabled: boolean; snapshot?: SessionSnapshot | null }
  & ({ kind: "address"; address: string } | { kind: "session"; local_session: LocalSession });
export interface Runtime {
  machine: Machine;
  forward?: AddressPcForward | undefined;
  hc?: { id: string; name: string; bridge?: MachineBridge | undefined };
  /** a `session` PC's own server (startSessionBridge), while it runs */
  session?: MachineBridge | undefined;
  endpoint?: { url: string; token: string } | undefined;
  observer?: WebSocket | undefined;
  retry?: ReturnType<typeof setTimeout> | undefined;
  /** when `retry` runs, by `now` (Machine.retry_in_ms) */
  retryAt?: number;
  triedAt?: number;
  poll?: ReturnType<typeof setInterval>;
  refreshTimer?: ReturnType<typeof setTimeout> | undefined;
  attempts: number;
  /**
   * when, by `now`, the first of the tries to connect that failed in a row since the session was last up failed
   * (Machine.failing_ms); a session lost is not a failed try
   */
  failingSince?: number | undefined;
  generation: number;
  refreshing: boolean;
  refreshQueued: boolean;
  snapshotRevision: number;
  terminals: Set<() => void>;
  acceptedEpoch?: string | undefined;
  candidate?: SessionSnapshot | undefined;
  candidateRun?: string | undefined;
  verification?: SourceCheck | undefined;
  finishes: FinishEpochLedger;
  failures: RemoteFailures;
  /** the connection (`generation`) web push last had a roster of that no status frame raced */
  alertsRead?: number;
  ownOffer?: PcUpdateOffer | null | undefined;
  /** the release that offer names (its latest_revision): an update asked for installs only that one */
  offerRevision?: string | undefined;
  offerTimer?: ReturnType<typeof setInterval> | undefined;
  offerReading?: number | undefined;
  ownJob?: { id: string; abort: AbortController; finished?: Promise<void>; asked?: boolean } | undefined;
  moveWatch?: { timer?: ReturnType<typeof setTimeout>; reading: boolean; again: boolean } | undefined;
}
export class PcUpdateRefused extends Error {}
export function savedOrigin(value: unknown): value is string {
  try { return addressOrigin(value) === value; } catch { return false; }
}
/**
 * A `session` PC's herdr session as saved, or null: its socket, its label, its name when not herdr's default, and
 * `on_core` once it served herdr-core (an entry saved before that field loads as one that did not).
 */
export function savedSession(value: unknown): LocalSession | null {
  if (typeof value !== "object" || value === null) return null;
  const { socket_path: socket, label, session, on_core: onCore } = value as Record<string, unknown>;
  if (!validHerdrSocket(socket) || typeof label !== "string" || label.length > 256) return null;
  if (session !== undefined && (typeof session !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(session))) return null;
  if (onCore !== undefined && onCore !== true) return null;
  return { socket_path: socket, label, ...(session === undefined ? {} : { session }), ...(onCore ? { on_core: true as const } : {}) };
}
/** Why POST /api/machines/local-sessions added no PC, answered as `local_session_<failure>`. */
export class LocalSessionError extends Error {
  constructor(readonly failure: "invalid" | "served" | "added" | "gone" | "refused" | "held", message: string) { super(message); }
}
/** How the manager reaches the herdr sessions of this PC; MachineManager's `sessions` option replaces them in a test. */
export interface LocalSessions {
  /** a session PC's own server (startSessionBridge), on herdr-core's session `core` when given */
  start(pc: { id: string; name: string; socket: string; core?: { session: string; socket: string } | undefined }, signal: AbortSignal): Promise<MachineBridge>;
  /** chosenHerdrSocketStatus: this account's socket under its herdr folders, and answering */
  status(socket: string): Promise<"usable" | "gone" | "refused">;
  /** discoverHerdrSessions: the herdr sessions running on this PC */
  find(): Promise<FoundHerdrSession[]>;
  /** runningCoreSessions: the herdr-core sessions whose core answers on this PC */
  cores(): Promise<string[]>;
  /** sessionSocket: where herdr-core's session `session` listens */
  coreSocket(session: string): string;
  /** whether that core answers, and whether another Ovis holds its lock (core-lock.ts): its words then */
  coreStatus(socket: string): Promise<"usable" | "gone" | { refused: string }>;
  /** herdrSessionSocket: where herdr puts the socket of session `session` (its default session without one) */
  herdrSocket(session: string | undefined): string;
  /** what this server serves itself: its herdr socket (the one it was started for, on herdr-core) and the core it holds */
  served(): { herdr: string | null; core: string | null };
}
/** herdr-core's session for a herdr session: the one of the same name, hc's shared `default` for herdr's default session */
export const coreSessionOf = (session: string | undefined): string => session ?? "default";
/**
 * how often a PC's move badge is read again: every minute, and every 5 s while its move waits or runs.
 * Each read has that PC build its whole plan, so not more often.
 */
export const MOVE_OFFER_MS = { idle: 60_000, active: 5000 };
export const HC_MACHINE_MANAGED = "This PC is a machine of herdr-core: add, rename or remove it with `hc machine` or in the Herdr app.";
export const LOCAL_SESSION_NO_UPDATE = "This PC is a herdr session of this PC: it runs this Ovis, so it has nothing to update. Update this Ovis instead.";
export const LOCAL_SESSION_NO_MOVE = "This PC is a herdr session of this PC: Ovis does not move it to herdr-core from here.";
export const SOURCE_CHECK_INTERVAL_MS = 1000;
export const DEMANDED_RETRY_INTERVAL_MS = 5000;
/** So many times a PC that was lost is tried once a second, as an update of its Ovis takes it away for a few; then ever less often. */
export const QUICK_TRIES = 8;
export interface SourceCheck { token: number; promise: Promise<string | null>; abort: AbortController }
export type SourceProof = { boot_id: string } | { refused: "unknown" | "interval" | "unverified" };

export function olderOrderRead(cached: SessionSnapshot | null | undefined, incoming: SessionSnapshot): boolean {
  return !!cached && typeof cached.order_epoch === "string" && cached.order_epoch === incoming.order_epoch
    && Number.isSafeInteger(cached.read_seq) && Number.isSafeInteger(incoming.read_seq) && incoming.read_seq! < cached.read_seq!;
}

export const OWN_UPDATE_POLL_MS = 2000;
export const OWN_UPDATE_START_MS = 60_000;
export const OWN_CHECK_WAIT_MS = 30_000;


export function forAlerts(panes: readonly HerdrPane[]): HerdrPane[] {
  return panes.map((pane) => pane.background_wait ? { ...pane, agent_status: alertStatus(pane.agent_status, true) } : pane);
}
