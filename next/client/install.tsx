import { Download, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AgentCatalogResponse, AgentCatalogRow, AgentTabStarted } from "../protocol/settings-agents.ts";
import { go } from "./go.ts";
import { within } from "./outbox.ts";
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkTo } from "./pcs.ts";
import { pcApi, readError } from "./settings-parts.tsx";
import { fetch } from "./way.ts";
import { t } from "./words.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";

/** An install that somebody began here: the vendor's own installer, which runs in a terminal of the PC. */
export interface Install { since: number; /** That terminal, once the PC has opened it. */ pane: string | null; /** Why the agent is not there, as somebody reads it. */ why: string | null; /** It takes too long. */ late?: true }
/** So often it is looked whether the agent is there. After `LONGEST_MS` it is said that it takes too long, and it is looked for on. */
const LOOK_MS = 3_000, LONGEST_MS = 10 * 60_000;
/** So long an answer of the PC may take. */
const ANSWER_MS = 30_000;

/** By the address of the PC and the agent. They run on in their terminals while the settings are closed, and are found again here. */
const installs = new Map<string, Install>(), readers = new Set<() => void>();
let version = 0;
function keep(at: string, is: Install | null): void {
  if (is) installs.set(at, is); else installs.delete(at);
  version++;
  for (const read of readers) read();
}
const listen = (read: () => void): (() => void) => { readers.add(read); return () => { readers.delete(read); }; };

/** The installs of one PC. `there`: what the PC has now, with the agent that has come. */
export function useInstalls(pc: PcView, there: (found: AgentCatalogResponse, agent: string) => void): { of: (agent: string) => Install | undefined; begin: (agent: string) => void } {
  useSyncExternalStore(listen, () => version);
  const latest = useRef(there), at = (agent: string): string => `${pc.address}|${agent}`, mine = (): [string, Install][] => [...installs].filter(([key]) => key.startsWith(at("")));
  latest.current = there;
  const looks = pc.connection === "live" && mine().some(([, { pane }]) => pane !== null);
  useEffect(() => {
    if (!looks) return;
    const over = new AbortController();
    let asking = false;
    const look = async (): Promise<void> => {
      if (document.hidden || asking) return;
      asking = true;
      const found = await fetch(pcApi(pc, "agent-catalog"), { signal: within(ANSWER_MS, over.signal) }).then((r) => r.ok ? r.json() as Promise<AgentCatalogResponse> : null).catch(() => null);
      asking = false;
      if (over.signal.aborted) return;
      for (const [key, is] of mine()) {
        if (is.pane === null) continue;
        const agent = key.slice(at("").length);
        if (found?.agents.some(({ id, state }) => id === agent && state.installed === true)) { keep(key, null); latest.current(found, agent); }
        // while nobody looked at the page nothing was asked: the first answer after that decides
        else if (is.why === null && Date.now() - is.since >= LONGEST_MS + (found ? 0 : ANSWER_MS)) keep(key, { ...is, why: "", late: true });
      }
    };
    void look();
    const timer = setInterval(() => void look(), LOOK_MS), back = (): void => void look();
    document.addEventListener("visibilitychange", back);
    return () => { over.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, [pc.id, pc.address, looks]);
  const begin = async (agent: string): Promise<void> => {
    const key = at(agent), before = installs.get(key), since = Date.now();
    // the first one may have started the installer: no second one until the PC has answered
    if (before && before.pane === null && before.why === null) return;
    keep(key, { since, pane: null, why: null });
    const tell = (pane: string | null, why: string | null): void => { if (installs.get(key)?.since === since) keep(key, { since, pane, why }); };
    try {
      const r = await fetch(pcApi(pc, "agent-catalog/install"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent }), signal: within(ANSWER_MS) });
      if (r.ok) tell((await r.json() as AgentTabStarted).pane_id, null); else tell(null, (await readError(r, t.notDone)).message);
    } catch { tell(null, t.maybeDone); }
  };
  return { of: (agent) => installs.get(at(agent)), begin: (agent) => void begin(agent) };
}

/** An agent that is not there yet. One press installs it, and while that runs the ring leads to its terminal. */
export function InstallTile({ pc, agent, is, onInstall, w }: { pc: PcView; agent: AgentCatalogRow; is: Install | undefined; onInstall: () => void; w: AgentsSettingsWords }) {
  const runs = is !== undefined && is.why === null, pane = runs ? is.pane : null, label = !is ? w.agents.installOne : !runs ? w.agents.installAgain : pane === null ? w.agents.installing : w.agents.installingOpen;
  return <div className="flex min-h-11 items-center gap-2 rounded-md border border-hair bg-frame px-3 py-2 shadow-edge" aria-busy={runs || undefined}>
    <Mark agent={{ id: agent.id, name: agent.name }} size={20} /><span className="min-w-0 flex-1 text-sm/tight font-medium text-dim wrap-anywhere" title={agent.name}>{agent.name}</span>
    <button type="button" className="inline-flex min-h-8.5 flex-none items-center justify-center gap-1 rounded-md border border-line bg-box px-2 text-xs font-medium text-strong shadow-control hover:bg-hover disabled:opacity-50 touch:min-h-11 touch:min-w-11" aria-disabled={runs && pane === null || undefined} disabled={!runs && pc.connection !== "live"} aria-label={label(agent.name)} title={runs ? label(agent.name) : undefined} onClick={() => { if (!runs) onInstall(); else if (pane !== null) go(linkTo(pc, pane, "terminal")); }}>
      {runs ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : <>{is ? <RotateCw size={13} aria-hidden="true" /> : <Download size={13} aria-hidden="true" />}<span className="sr-only wide:not-sr-only">{is ? w.tryAgain : w.agents.install}</span></>}
    </button>
  </div>;
}

/** Why they did not come, for all of them that somebody tried. */
export const NotInstalled = ({ agents, of, w }: { agents: readonly AgentCatalogRow[]; of: (agent: string) => Install | undefined; w: AgentsSettingsWords }) => {
  const failed = agents.flatMap(({ id, name }) => { const { why = null, late } = of(id) ?? {}; return why === null ? [] : [w.agents.notCome(name, late ? w.agents.tooLong : why)]; });
  return failed.length > 0 && <p className="mt-2 text-xs text-blocked" role="alert">{failed.join(" ")}</p>;
};
