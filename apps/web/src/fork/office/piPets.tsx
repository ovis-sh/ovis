import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { paneStorageId, pcServerId, type Machine } from "../../../../../packages/protocol/machines.ts";
import { DETACHED_CONVERSATION_WATCHES } from "../../../../../packages/protocol/conversation-watch.ts";
import { fetchPaneConversation } from "../../lib/api.ts";
import { useMachineId } from "../../lib/machineContext.tsx";
import { useMachineSessions } from "../../lib/machineSessionContext.tsx";
import { useRosterMachines } from "../../lib/rosterStore.ts";
import { useSettings } from "../../lib/settings.ts";
import { speciesOf, type Species } from "./Pet.tsx";

const PROVIDER_PETS: ReadonlyMap<string, Species> = new Map([
  ["openai", "bot"], ["openai-codex", "bot"],
  ["anthropic", "crab"], ["claude-bridge", "crab"],
  ["google", "arch"], ["google-gemini-cli", "arch"], ["google-antigravity", "arch"], ["antigravity", "arch"],
]);
export const piProviderPet = (provider: string | null | undefined): Species | undefined => PROVIDER_PETS.get(provider ?? "");

const EMPTY: ReadonlyMap<string, Species> = new Map();
const PiPets = createContext(EMPTY);

type Target = [machineId: string, paneId: string, identity: string];
function petTargets(machines: readonly Machine[]): Target[] {
  return machines.filter((machine) => machine.state === "connected").sort((a, b) => a.id.localeCompare(b.id)).flatMap((machine) => {
    const panes = (machine.snapshot?.panes ?? []).filter((pane) => pane.agent === "pi").sort((a, b) => a.pane_id.localeCompare(b.pane_id));
    return panes.slice(0, DETACHED_CONVERSATION_WATCHES).map((pane): Target => [machine.id, pane.pane_id,
      JSON.stringify([machine.id, pcServerId(machine), machine.snapshot?.herdr_lifetime, pane.pane_id, pane.terminal_id, pane.agent_session?.value])]);
  });
}

type SetPet = (identity: string, species: Species | undefined) => void;

/** The interest and pending read belong to this session, not to the current list of desks. */
function PiPetWatch({ machineId, paneId, identity, setPet }: { machineId: string; paneId: string; identity: string; setPet: SetPet }) {
  const sessions = useMachineSessions();
  useEffect(() => {
    if (sessions === null) return;
    const session = sessions.get(machineId);
    const controller = new AbortController();
    let epoch = session.epoch;
    let watched = false, inFlight = false, again = false;
    const refresh = async (): Promise<void> => {
      if (controller.signal.aborted) return;
      if (inFlight) { again = true; return; }
      inFlight = true;
      const at = session.epoch;
      try {
        const answer = await fetchPaneConversation(paneId, machineId, { prompts: 1, signal: controller.signal });
        if (!controller.signal.aborted && at === session.epoch && answer.source === "pi-transcript") {
          setPet(identity, piProviderPet(answer.metadata?.provider));
        }
      } catch { /* A failed read leaves the last verified pet until the next change. */ }
      finally {
        inFlight = false;
        if (again) { again = false; void refresh(); }
      }
    };
    const connect = () => {
      const reconnected = epoch !== session.epoch;
      epoch = session.epoch;
      if (reconnected) watched = false;
      const subscribed = !watched && session.socket.watchDetachedConversation(paneId, true);
      if (subscribed) watched = true;
      if (reconnected || subscribed) void refresh();
    };
    const off = session.on((message) => {
      if (message.type === "features" || message.type === "snapshot") connect();
      if (message.type === "conversation-changed" && message.pane_id === paneId) void refresh();
    });
    connect();
    if (!watched) void refresh(); // Older bridges can still supply the initial model.
    session.connect();
    return () => {
      controller.abort();
      off();
      if (watched && epoch === session.epoch) session.socket.watchDetachedConversation(paneId, false);
      setPet(identity, undefined);
    };
  }, [sessions, machineId, paneId, identity, setPet]);
  return null;
}

/** One interest per Pi session, shared by desks and all the avatar copies. */
export function PiPetModelsProvider({ machines: listed, children }: { machines: readonly Machine[]; children: ReactNode }) {
  const machines = useRosterMachines(listed);
  const { settings } = useSettings();
  const targetsKey = JSON.stringify(settings.agentsView === "office" && settings.piPetsFollowModel ? petTargets(machines) : []);
  const targets = useMemo(() => JSON.parse(targetsKey) as Target[], [targetsKey]);
  const [confirmed, setConfirmed] = useState(EMPTY);
  const setPet = useCallback<SetPet>((identity, species) => {
    setConfirmed((old) => {
      if (old.get(identity) === species) return old;
      const next = new Map(old);
      if (species === undefined) next.delete(identity); else next.set(identity, species);
      return next;
    });
  }, []);
  const pets = useMemo(() => {
    const current = new Map<string, Species>();
    for (const [machineId, paneId, identity] of targets) {
      const species = confirmed.get(identity);
      if (species !== undefined) current.set(paneStorageId(machineId, paneId), species);
    }
    return current.size === 0 ? EMPTY : current;
  }, [confirmed, targets]);
  return <PiPets.Provider value={pets}>
    {targets.map(([machineId, paneId, identity]) => <PiPetWatch key={identity} machineId={machineId} paneId={paneId} identity={identity} setPet={setPet} />)}
    {children}
  </PiPets.Provider>;
}

export const usePiPets = () => useContext(PiPets);
export function officeSpecies(pets: ReadonlyMap<string, Species>, agent: string | null | undefined, machineId: string, paneId?: string | null): Species {
  return (agent === "pi" && paneId != null ? pets.get(paneStorageId(machineId, paneId)) : undefined) ?? speciesOf(agent);
}
export function useOfficeSpecies(agent: string, paneId?: string | null, machineId?: string): Species {
  const here = useMachineId();
  return officeSpecies(usePiPets(), agent, machineId ?? here, paneId);
}
