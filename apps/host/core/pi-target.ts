import { capturePiDeliveryAnchorRetrying, type PiDeliveryAnchor } from "../agents/pi/pi-delivery.ts";
import { piTranscriptPath, piUnwrittenHeaderId } from "../agents/pi/pi.ts";
import { agentSessionKey } from "../../../packages/protocol/live-session.ts";
import type { PiBranchSelection } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { AgentInfo } from "../../../packages/protocol/runtime-api.ts";
import { HerdrError, paneGet } from "../herdr/client.ts";
import type { HeldPiPin, PendingIdentity } from "../panes/pending-input.ts";

type Target = NonNullable<PendingIdentity["piSession"]>;

const piChanged = () => new HerdrError("pending_target_changed", "Pi changed conversations. Review the message before sending it again.");

/** herdr's own Pi report is part of a message's identity once either capture saw it: the pane snapshot's session or agent.get's. */
export const piReportRequired = (identity: PendingIdentity): boolean =>
  identity.agent === "pi" && (identity.session != null || identity.piSession?.herdrNamed === true);

/**
 * herdr's own Pi report, read once more after the branch lookup as the last check before a write: a report lost while that
 * lookup awaited is not seen by it. herdr cannot compare and write in one call, so a loss during the write's own call is not seen.
 */
export async function piReportKept(paneId: string, pinned: PendingIdentity): Promise<void> {
  if (!piReportRequired(pinned)) return;
  const now = agentSessionKey((await paneGet(paneId)).agent_session);
  if (now === null || (pinned.session != null && now !== pinned.session)) throw piChanged();
}

/** A saved copy sent again keeps the Pi pin its held message was taken under; another report or branch then holds it. */
export function adoptHeldPiPin(current: PendingIdentity, held: HeldPiPin): void {
  if (held.session != null && current.session !== held.session) throw piChanged();
  if (held.piSession) current.piSession = held.piSession;
}

/** A receipt lookup that finds the required herdr report missing marks the target changed, even if the report is back later. */
async function receiptLookup(paneId: string, identity: PendingIdentity) {
  let reported = false;
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true,
    onHerdrSession: () => { reported = true; } }).catch(() => null);
  if (found === null || reported || !piReportRequired(identity)) return found;
  identity.piConflict = true;
  return null;
}

/** The transcript position a pinned Pi message's receipt starts from, read after its paste; null leaves it unconfirmed. */
export async function piReceiptAnchor(paneId: string, identity: PendingIdentity): Promise<PiDeliveryAnchor | null> {
  const found = await receiptLookup(paneId, identity);
  if (found === null) return null;
  const path = "unwritten" in found ? found.unwritten.path : found.path;
  if (!identity.piSession || path !== identity.piSession.path
    || ("path" in found && found.selection?.generation !== identity.piSession.selection)) return null;
  if (!("unwritten" in found)) return capturePiSelectedAnchor(paneId, found, identity);
  // Pi 1.3 names a prospective file `<UTC timestamp>_<session UUID>.jsonl`; its header
  // carries only that UUID. Anything outside the exact contract is confirmation-unavailable.
  const expected = piUnwrittenHeaderId(path);
  return expected === null ? null : capturePiDeliveryAnchorRetrying(path, true, expected);
}

/**
 * Start at frame admission, not in the pane's serialized lane. A cold result stays cold.
 * `herdrNamed` records that herdr's own session report was part of the evidence this lookup checked.
 */
export async function piTarget(paneId: string, onForegroundPi?: () => void, agent?: AgentInfo | null): Promise<Target | undefined> {
  let herdrNamed = false;
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true, onForegroundPi,
    onHerdrSession: () => { herdrNamed = true; }, ...(agent === undefined ? {} : { agent }) }).catch(() => null);
  if (!found) return undefined;
  const named = herdrNamed ? { herdrNamed: true as const } : {};
  return "unwritten" in found ? { path: found.unwritten.path, fileIdentity: null, ...named }
    : { path: found.path, fileIdentity: found.identity, selection: found.selection?.generation, ...named };
}

/**
 * An append can land during capture backoff or after the offset was taken, so pair the offset
 * only with a leaf that was selected on both sides of it. Another branch (a new generation) is null.
 */
async function capturePiSelectedAnchor(paneId: string, found: { path: string; identity: string; selection?: PiBranchSelection }, pinned: PendingIdentity): Promise<PiDeliveryAnchor | null> {
  let selection = found.selection;
  for (let attempt = 0; attempt < 3; attempt++) {
    const anchor = await capturePiDeliveryAnchorRetrying(found.path);
    if (!anchor || !selection) return anchor;
    const current = await receiptLookup(paneId, pinned);
    if (!current || !("path" in current) || current.path !== found.path || current.identity !== found.identity
      || current.selection?.generation !== selection.generation) return null;
    if (current.selection.leaf === selection.leaf) return { ...anchor, ...selection };
    selection = current.selection;
  }
  return null;
}

/**
 * The extension's live session and branch are the primary proof. herdr-core never reports a Pi
 * session, so there the extension alone counts; but a herdr report seen at submit is evidence too,
 * and its loss (an exit or replacement herdr saw first) is not proof that nothing changed. A report
 * that appears later must already name the extension's file (`piTranscriptPath`).
 */
export function checkPiTarget(expected: Target, now: Target | undefined): void {
  if (now?.path !== expected.path || now.selection !== expected.selection
    || (expected.fileIdentity !== null && now.fileIdentity !== expected.fileIdentity)
    || (expected.herdrNamed === true && now.herdrNamed !== true)) {
    throw piChanged();
  }
}

/** Keep the foreground evidence available while the slower branch check is still running. */
export function submittedPi(paneId: string, atArrival?: Promise<AgentInfo | null>) {
  let foreground = false, settled = false, openCode = false;
  let writer: PendingIdentity | undefined;
  const observed = () => {
    foreground = true;
    if (writer) writer.piConflict = true;
  };
  const target = atArrival ? atArrival.then(agent => {
    openCode = agent?.agent === "opencode";
    if (openCode && writer && writer.agent !== "opencode") writer.piConflict = true;
    return piTarget(paneId, observed, agent);
  }) : piTarget(paneId, observed);
  void target.then(pi => {
    if (pi) observed();
    settled = true;
  });
  return {
    target,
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
