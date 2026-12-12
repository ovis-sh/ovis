import { attemptReached, relayHintOf } from "../../../../../packages/mux/relay-resume.ts";
import type { AttemptReport, ClientResumeAttempt, RelayHint } from "../../../../../packages/mux/relay-resume.ts";

/** What one reconnect heard so far: a fresh attempt's, or a resume attempt's. */
export interface Heard {
  /** the PC itself: a resume's answer or refusal, a direct carrier's `assigned` (the PC sends it), its first frame on a fresh open */
  readonly pc: boolean;
  /** what the relays' `assigned` said of the PC (relayHintOf) */
  readonly relay: RelayHint | undefined;
}

/**
 * The one rule for the PC row's cause: the PC heard is none; a relay that has nobody for it is `pc`; any other word of a
 * relay is none; and only a reconnect that is over with nothing heard is `relay`. Null while nothing is heard: the cause
 * stays as it is.
 */
export function causeOf(heard: Heard, over: boolean): "pc" | "relay" | undefined | null {
  if (heard.pc) return undefined;
  if (heard.relay !== undefined) return heard.relay === "absent" ? "pc" : undefined;
  return over ? "relay" : null;
}

/** What a resume attempt heard, with what its report says once it is over (a direct lane that opened reached the PC). */
export function attemptHeard(attempt: ClientResumeAttempt, report?: AttemptReport): Heard {
  return { pc: attempt.pcAnswered || attempt.directAssigned || (report !== undefined && attemptReached(report)), relay: attempt.relayHint };
}

/** What reconnecting found so far while no carrier is up, as RelayTransport.unreached tells it. */
export class ReachCause {
  private found: "pc" | "relay" | undefined;
  /** what the fresh attempt under way heard */
  private heard: Heard = { pc: false, relay: undefined };

  constructor(private readonly routeChanged: () => void) {}

  get unreached(): "pc" | "relay" | undefined { return this.found; }

  /** A carrier is up: no cause, told with the route, and what a later attempt hears is its own. */
  up(): void { this.found = undefined; this.fresh(); }

  fresh(): void { this.heard = { pc: false, relay: undefined }; }

  /** The fresh attempt's relay assigned its socket, saying this of the PC. */
  relayAnswered(pcOnline: boolean | undefined): void {
    this.heard = { ...this.heard, relay: relayHintOf(this.heard.relay, pcOnline) };
    this.tell(this.heard, false);
  }

  pcHeard(): void {
    this.heard = { ...this.heard, pc: true };
    this.tell(this.heard, false);
  }

  /** The fresh attempt failed: `pcAway`, a relay held it for a PC that never answered. */
  failed(pcAway: boolean): void { this.tell(pcAway ? { pc: false, relay: "absent" } : this.heard, true); }

  tell(heard: Heard, over: boolean): void {
    const cause = causeOf(heard, over);
    if (cause !== null) this.unreachedNow(cause);
  }

  unreachedNow(found: "pc" | "relay" | undefined): void {
    if (this.found === found) return;
    this.found = found;
    this.routeChanged();
  }
}
