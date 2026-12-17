import { capturePiDeliveryAnchorRetrying, type PiDeliveryAnchor } from "../agents/pi/pi-delivery.ts";
import { piTranscriptPath, piUnwrittenHeaderId, type PiTranscriptOptions } from "../agents/pi/pi.ts";
import type { AgentInfo, AgentSessionInfo } from "../../../packages/protocol/runtime-api.ts";
import { HerdrError } from "../herdr/client.ts";
import { samePendingIdentity, type PendingIdentity, type ReportRead } from "../panes/pending-input.ts";

type Pin = NonNullable<PendingIdentity["piSession"]>;
/** The pin one confirmed lookup makes, and the terminal of the herdr record it went by. */
type Seen = Pin & { readonly terminalId: string };
/** One confirmed lookup: what piTranscriptPath found, the pin it makes when it confirmed one, and every read of herdr's record it made. */
type Look = { readonly found: Awaited<ReturnType<typeof piTranscriptPath>>; readonly seen: Seen | undefined; readonly reads: readonly ReportRead[] };

/** One clock for every read of herdr's report: when this process asked, and when it had the answer. */
let clock = 0;
export const piClock = (): number => ++clock;

const piChanged = () => new HerdrError("pending_target_changed", "Pi changed conversations. Review the message before sending it again.");

/** herdr's own report of the pinned file: its Pi path report of the file the extension named, as Pi wrote it. */
const namesPin = (report: AgentSessionInfo, pin: Pin): boolean =>
  report.agent === "pi" && report.source === "herdr:pi" && report.kind === "path" && report.value === pin.named;

/**
 * herdr's report as evidence for a Pi pin: the one rule every read of herdr's record goes through. A read names the pinned
 * file, names nothing, or names something else. The pin keeps when the earliest read that named the file was answered
 * (`seenAt`) and when the latest read that named nothing was asked (`missedAt`). A read holds the target when it names
 * something else, when it names nothing and was asked after a read that named the file was answered, or when it names the
 * file and a read that named nothing was asked after this one was answered (a read merged late, as a send's own lookup is).
 * Reads this process cannot order, one asked before the other was answered, are never judged against each other, so a
 * report that appears is no loss. Every sighting and miss is kept, also from a read that holds, so a later send of the
 * message still requires what this one saw. Returns whether any read holds.
 */
export function reportHolds(pin: Pin, reads: Iterable<ReportRead>): boolean {
  let holds = false;
  for (const { startedAt, endedAt, report } of reads) {
    if (report === null) {
      if (pin.seenAt !== undefined && startedAt > pin.seenAt) holds = true;
      pin.missedAt = Math.max(pin.missedAt ?? startedAt, startedAt);
    } else if (namesPin(report, pin)) {
      if (pin.missedAt !== undefined && pin.missedAt > endedAt) holds = true;
      pin.seenAt = Math.min(pin.seenAt ?? endedAt, endedAt);
    } else {
      holds = true;
    }
  }
  return holds;
}

/** One confirmed lookup ending on the extension's branch proof (piTranscriptPath). `askedAt`: when its first record was asked for. */
async function look(paneId: string, options: PiTranscriptOptions = {}, askedAt = piClock()): Promise<Look> {
  const reads: ReportRead[] = [];
  let terminalId: string | undefined, roundAt = askedAt;
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true, ...options,
    onRound: () => { roundAt = piClock(); },
    onAgent: (agent) => {
      terminalId ??= agent.terminal_id;
      reads.push({ startedAt: reads.length === 0 ? askedAt : roundAt, endedAt: piClock(), report: agent.agent_session ?? null });
    } }).catch(() => null);
  if (!found || !("path" in found) || found.named === undefined || terminalId === undefined) return { found, seen: undefined, reads };
  const seen: Seen = { path: found.path, named: found.named, fileIdentity: found.identity, selection: found.selection?.generation, terminalId };
  // its own reads give the pin it makes its first evidence (piTranscriptPath already refuses reads that would hold here)
  return { found, seen: reportHolds(seen, reads) ? undefined : seen, reads };
}

/** Start at frame admission, not in the pane's serialized lane. A cold result stays cold. `arrival`: a record already asked for. */
export async function piTarget(paneId: string, onForegroundPi?: () => void, arrival?: { agent: AgentInfo | null; askedAt: number }): Promise<Look> {
  return look(paneId, { onForegroundPi, ...(arrival === undefined ? {} : { agent: arrival.agent }) }, arrival?.askedAt);
}

/**
 * The extension's live session and branch are the primary proof; herdr-core never reports a Pi session, so there they are
 * the only one. herdr's own report of the pinned file is evidence too, judged read by read (reportHolds), also the reads of
 * a lookup that then confirms nothing: what it saw is kept on the pin before it holds.
 */
export function checkPiTarget(pinned: PendingIdentity, { seen, reads }: Pick<Look, "seen" | "reads">): void {
  const pin = pinned.piSession;
  if (!pin || reportHolds(pin, reads) || !seen || seen.path !== pin.path || seen.selection !== pin.selection
    || (pin.fileIdentity !== null && seen.fileIdentity !== pin.fileIdentity) || seen.terminalId !== pinned.terminalId) {
    throw piChanged();
  }
}

/**
 * Pin what a send's own lookup saw, with the pane snapshot it was admitted on (`reportRead`), or check both against the pin
 * already held. False when the lookup confirmed no target; a pin already held keeps what that lookup saw all the same.
 */
export function pinPiTarget(identity: PendingIdentity, { seen, reads }: Look): boolean {
  if (!identity.piSession && seen) {
    const { terminalId: _terminalId, ...pin } = seen;
    identity.piSession = pin;
  }
  if (!identity.piSession) return false;
  const all = identity.reportRead === undefined ? reads : [identity.reportRead, ...reads];
  if (seen) checkPiTarget(identity, { seen, reads: all });
  else if (reportHolds(identity.piSession, all)) throw piChanged();
  return seen !== undefined;
}

/**
 * A pane snapshot read on the way is a read of herdr's report too: a Pi pin judges it (true: it holds the target), and an
 * unpinned Pi message keeps the latest for the pin a Send now makes.
 */
export function piSnapshotHolds(identity: PendingIdentity, snapshot: PendingIdentity): boolean {
  if (identity.agent !== "pi" || snapshot.reportRead === undefined) return false;
  if (identity.piSession) return reportHolds(identity.piSession, [snapshot.reportRead]);
  identity.reportRead = snapshot.reportRead;
  return false;
}

/**
 * A saved copy sent again goes only where its held message was pinned: the check a steer of the held row makes
 * (pendingContext), the same agent, terminal, session and process with herdr's report kept, then the held Pi pin, which
 * the resend's own capture can only strengthen (pinPiTarget).
 */
export function adoptHeldPiPin(current: PendingIdentity, held: PendingIdentity): void {
  if (!samePendingIdentity(held, current) || (held.session != null && current.session == null)) throw piChanged();
  if (held.piSession) current.piSession = held.piSession;
}

/**
 * A receipt lookup after the paste that cannot confirm the pinned target (no answer, another file, branch, agent,
 * terminal or report) marks the target changed, so the Enter is withheld even if all is back by the next check.
 */
async function receiptLookup(paneId: string, identity: PendingIdentity) {
  const looked = await look(paneId);
  try { checkPiTarget(identity, looked); } catch {
    identity.piConflict = true;
    return null;
  }
  return looked.found;
}

/** The transcript position a pinned Pi message's receipt starts from, read after its paste; null leaves it unconfirmed. */
export async function piReceiptAnchor(paneId: string, identity: PendingIdentity): Promise<PiDeliveryAnchor | null> {
  const found = await receiptLookup(paneId, identity);
  if (found === null) return null;
  if (!("unwritten" in found)) return capturePiSelectedAnchor(paneId, found, identity);
  // Pi 1.3 names a prospective file `<UTC timestamp>_<session UUID>.jsonl`; its header
  // carries only that UUID. Anything outside the exact contract is confirmation-unavailable.
  const expected = piUnwrittenHeaderId(found.unwritten.path);
  return expected === null ? null : capturePiDeliveryAnchorRetrying(found.unwritten.path, true, expected);
}

/**
 * An append can land during capture backoff or after the offset was taken, so pair the offset
 * only with a leaf that was selected on both sides of it. Another branch (a new generation) is null.
 */
async function capturePiSelectedAnchor(paneId: string, found: Extract<NonNullable<Awaited<ReturnType<typeof piTranscriptPath>>>, { path: string }>, pinned: PendingIdentity): Promise<PiDeliveryAnchor | null> {
  let selection = found.selection;
  for (let attempt = 0; attempt < 3; attempt++) {
    const anchor = await capturePiDeliveryAnchorRetrying(found.path);
    if (!anchor || !selection) return anchor;
    const current = await receiptLookup(paneId, pinned);
    if (!current || !("path" in current) || !current.selection) return null;
    if (current.selection.leaf === selection.leaf) return { ...anchor, ...selection };
    selection = current.selection;
  }
  return null;
}

/** Keep the foreground evidence available while the slower branch check is still running. */
export function submittedPi(paneId: string, atArrival?: Promise<AgentInfo | null>) {
  let foreground = false, settled = false, openCode = false;
  let writer: PendingIdentity | undefined;
  const observed = () => {
    foreground = true;
    if (writer) writer.piConflict = true;
  };
  // the arrival record was asked for in the caller's turn, just before this
  const askedAt = piClock();
  const looked = atArrival ? atArrival.then(agent => {
    openCode = agent?.agent === "opencode";
    if (openCode && writer && writer.agent !== "opencode") writer.piConflict = true;
    return piTarget(paneId, observed, { agent, askedAt });
  }) : piTarget(paneId, observed);
  void looked.then(({ seen }) => {
    if (seen) observed();
    settled = true;
  });
  return {
    looked,
    target: looked.then(({ seen }) => seen),
    watchNonPi(identity: PendingIdentity) {
      if (openCode && identity.agent !== "opencode") throw new HerdrError("pending_target_changed", "OpenCode was in front when the message was submitted.");
      if (foreground) throw new HerdrError("pending_target_changed", "Pi was in front when the message was submitted.");
      if (!settled) {
        writer = identity;
        // Finishing discovery later cannot excuse a lost foreground match between paste and Enter.
        writer.requireProgram = true;
      }
    },
  };
}
