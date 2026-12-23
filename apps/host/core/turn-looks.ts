import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { HerdrLifetime } from "../herdr-host/herdr-lifetime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { agentGet, HerdrError } from "../herdr/client.ts";
import type { PendingInputs } from "../panes/pending-input.ts";
import { turnMark } from "../panes/turn-mark.ts";

/** A live event of herdr's: herdr's own word in it (`heard`), and what the queue took that as. */
type Heard = { heard: AgentStatus; status: AgentStatus; agent: string | null };

/**
 * The panes herdr is asked again for, for the turn the queue waits for (PendingInputs.look): one read at a time each, with
 * the latest event since the Enter was committed. An event told before that Enter's send is over is kept for the read after it.
 */
export function createTurnLooks<Owner, Lease>({ pending, lifetime, stopped, queued, refresh, drain }: {
  pending: PendingInputs<Owner, Lease>;
  lifetime: HerdrLifetime;
  stopped: () => boolean;
  /** what the queue is told of the pane where herdr says `read` */
  queued: (paneId: string, agent: string | null, read: AgentStatus) => AgentStatus;
  /** the collector reads herdr again */
  refresh: () => void;
  drain: (paneId: string) => void;
}) {
  const looks = lifetime.map<string, { reading: boolean; event: Heard | null }>();
  pending.wanted = (paneId, committed) => {
    const pane = looks.get(paneId) ?? { reading: false, event: null };
    looks.set(paneId, pane);
    if (committed) pane.event = null;
    if (pane.reading) return;
    pane.reading = true;
    void readTurnAgain(paneId);
  };
  /** What the queue takes herdr's status `read` as, or null where Ovis's own evidence overrules herdr's word. */
  function queueReading(paneId: string, agent: string | null, read: AgentStatus): AgentStatus | null {
    const status = queued(paneId, agent, read);
    return isAgentAtRest(read) === isAgentAtRest(status) && (read === "working") === (status === "working") ? status : null;
  }
  async function readTurnAgain(paneId: string): Promise<void> {
    const valid = lifetime.capture();
    const current = (): boolean => !stopped() && valid();
    for (let look = pending.look(paneId); look !== null; look = pending.look(paneId)) {
      try {
        const read = await agentGet(paneId);
        if (!current()) return;
        const event = looks.get(paneId)?.event ?? null;
        const reading = event?.heard === read.agent_status ? event.status : queueReading(paneId, event?.agent ?? read.agent ?? null, read.agent_status);
        if (reading !== null) pending.reread(paneId, look, reading, turnMark(read, capabilities().agents === "reported"));
      } catch (error) {
        if (!current()) return;
        // no agent is in the pane any more: its turn's end is not to be read there
        if (error instanceof HerdrError && error.code === "agent_not_found") pending.reread(paneId, look, "unknown", null);
        // herdr did not answer: the collector asks until it does, and its snapshot is a reading as well (pending.baseline), which
        // must not be made before the Enter is at the terminal either
        else if (!pending.sending(paneId)) refresh();
      }
      drain(paneId);
    }
    const pane = looks.get(paneId);
    if (pane && pending.sending(paneId)) pane.reading = false;
    else looks.delete(paneId);
  }
  /** An event the queue was just told (`pending.heard`): the look for it takes the same word of herdr's as the event did. */
  return { heard: (paneId: string, event: Heard): void => { const pane = looks.get(paneId); if (pane) pane.event = event; } };
}
