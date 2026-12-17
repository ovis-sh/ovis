import { capturePiDeliveryAnchorRetrying, type PiDeliveryAnchor } from "../agents/pi/pi-delivery.ts";
import { piTranscriptPath, piUnwrittenHeaderId, type PiTranscriptOptions } from "../agents/pi/pi.ts";
import { agentSessionKey } from "../../../packages/protocol/live-session.ts";
import type { AgentInfo } from "../../../packages/protocol/runtime-api.ts";
import { HerdrError } from "../herdr/client.ts";
import { samePendingIdentity, type PendingIdentity } from "../panes/pending-input.ts";

type Target = NonNullable<PendingIdentity["piSession"]>;
/**
 * What one confirmed lookup saw: the Pi target, and herdr's agent records it went by: the terminal, and the report's key at
 * its first read (`report`) and at its last round (`reportAfter`, the same read for a lookup with no round), as herdr gives
 * them. The target's path is the file the lookup authorized, symlinks resolved; a report names the path as Pi wrote it, and
 * the lookup has proven the two the same file.
 */
type Seen = Target & { readonly terminalId: string; readonly report: string | null; readonly reportAfter: string | null };

const piChanged = () => new HerdrError("pending_target_changed", "Pi changed conversations. Review the message before sending it again.");

/** A snapshot report that is not a report the lookup saw names another session: compared as herdr gave both. */
const reportDisagrees = (pinned: PendingIdentity, seen: Pick<Seen, "report" | "reportAfter">): boolean =>
  pinned.session != null && [seen.report, seen.reportAfter].some((report) => report !== null && report !== pinned.session);

/** One confirmed lookup ending on the extension's branch proof (piTranscriptPath), and what it saw. */
async function look(paneId: string, options: PiTranscriptOptions = {}) {
  let first: AgentInfo | undefined, last: AgentInfo | undefined;
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true, ...options,
    onAgent: (seen) => { first ??= seen; last = seen; } }).catch(() => null);
  if (!found || !first || !last) return { found: null, seen: undefined };
  const report = agentSessionKey(first.agent_session ?? null), reportAfter = agentSessionKey(last.agent_session ?? null);
  // a report either read saw is evidence the pin keeps (pinPiTarget)
  const herd = { terminalId: first.terminal_id, report, reportAfter,
    ...(report === null && reportAfter === null ? {} : { herdrNamed: true as const }) };
  const seen: Seen = "unwritten" in found ? { path: found.unwritten.path, fileIdentity: null, ...herd }
    : { path: found.path, fileIdentity: found.identity, selection: found.selection?.generation, ...herd };
  return { found, seen };
}

/** Start at frame admission, not in the pane's serialized lane. A cold result stays cold. */
export async function piTarget(paneId: string, onForegroundPi?: () => void, agent?: AgentInfo | null): Promise<Seen | undefined> {
  return (await look(paneId, { onForegroundPi, ...(agent === undefined ? {} : { agent }) })).seen;
}

/**
 * The extension's live session and branch are the primary proof. herdr-core never reports a Pi session, so there the
 * extension alone counts. A herdr report pinned by either capture (the pane snapshot's `session`, or a lookup's own
 * agent.get, `herdrNamed`) is evidence too: it must name the pinned file, and the lookup now must have seen it at its first
 * read and in its last round, in the pinned terminal. Losing it (an exit or replacement herdr saw first) is no proof that
 * nothing changed. A report that appears later is taken only when it names the extension's file.
 */
export function checkPiTarget(pinned: PendingIdentity, now: Seen | undefined): void {
  const pin = pinned.piSession;
  const reported = pinned.session != null || pin?.herdrNamed === true;
  if (!pin || !now || reportDisagrees(pinned, now) || now.path !== pin.path || now.selection !== pin.selection
    || (pin.fileIdentity !== null && now.fileIdentity !== pin.fileIdentity)
    || now.terminalId !== pinned.terminalId || (reported && (now.report === null || now.reportAfter === null))) {
    throw piChanged();
  }
}

/** Pin what a lookup saw, or check it against the pin already held and keep the stronger evidence of the two. */
export function pinPiTarget(identity: PendingIdentity, seen: Seen): void {
  if (identity.piSession) {
    checkPiTarget(identity, seen);
    if (seen.herdrNamed && !identity.piSession.herdrNamed) identity.piSession = { ...identity.piSession, herdrNamed: true };
    return;
  }
  const { terminalId, report, reportAfter, ...target } = seen;
  identity.piSession = target;
  if (terminalId !== identity.terminalId || reportDisagrees(identity, { report, reportAfter })) throw piChanged();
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
  const { found, seen } = await look(paneId);
  try { checkPiTarget(identity, seen); } catch {
    identity.piConflict = true;
    return null;
  }
  return found;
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
