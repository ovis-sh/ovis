import { useContext, useEffect, useState } from "react";
import { ShieldOff } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { useSettings } from "../lib/settings.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { fetchAgentCatalog } from "../lib/api.ts";
import { AGENT_PERMISSIONS, launchCapabilities, skipPermission } from "../lib/agentLaunchMode.ts";
import { matchesSettingsQuery } from "../lib/settingsSearch.ts";
import type { AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../../packages/protocol/supported-agents.ts";
import { AgentMark } from "./AgentMark.tsx";
import { AgentPermissionRow } from "./AgentPermissionRow.tsx";
import { LaunchDefaultRow, LaunchDefaultsHeader } from "./LaunchModelFields.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { SettingsGroup, SettingsQuery } from "./SettingsControls.tsx";
import { ROW_BUTTON } from "./SettingsRows.tsx";

/** the agents this PC's catalog lists, harnesses and assistants such as Hermes alike (null until it answers) */
function useCatalogAgents(): { agents: AgentCatalogRow[] | null; failed: boolean; retry: () => void } {
  const machineId = useMachineId();
  const [agents, setAgents] = useState<AgentCatalogRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setAgents(null);
    setFailed(false);
    fetchAgentCatalog(machineId, abort.signal).then(
      (answer) => setAgents(answer.agents),
      () => { if (!abort.signal.aborted) setFailed(true); },
    );
    return () => abort.abort();
  }, [machineId, reads]);
  return { agents, failed, retry: () => setReads((count) => count + 1) };
}

/** a catalog read that failed: said in place, with its retry */
function CatalogFailed({ retry }: { retry: () => void }) {
  const t = useT();
  return <p className="settings-item settings-hint" role="alert">{t("Could not read this PC's agents.")} <button type="button" className="btn btn-ghost" onClick={retry}>{t("Try again")}</button></p>;
}

/** Ovis's own saved settings: Claude Code's mode, Codex's sandbox and approvals, pi's ask before shell commands */
const SAVED = new Set(["claude", "codex", "pi"]);
const OWN_NAMES: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex", pi: "pi" };

/**
 * More settings → Agents, Permissions: every agent Ovis supports, one row each with what its launch really takes, and one action
 * that sets them all to skip asking. Ovis adds launch flags only; the agents' own config files are never written.
 */
export function PermissionsPage({ watching }: { watching: boolean }) {
  const t = useT();
  const { settings, update } = useSettings();
  const local = useMachineId() === "local";
  const { agents, failed, retry } = useCatalogAgents();
  const [confirming, setConfirming] = useState(false);
  const skipAll = (): void => update({
    claudeLaunchMode: "bypassPermissions",
    codexLaunchMode: "fullAccess",
    agentPermissions: Object.fromEntries(Object.entries(AGENT_PERMISSIONS).filter(([id]) => SUPPORTED_AGENT_KINDS.has(id)).map(([id, permission]) => [id, skipPermission(permission)])),
    ...(local ? { piApprovals: false } : {}),
  });
  // Ovis's own three are drawn whatever the catalog answers: a failed read must not hide what Ovis keeps
  const own: AgentCatalogRow[] = (["claude", "codex", "pi"] as const).map((id) => agents?.find((agent) => agent.id === id) ?? ({ id, name: OWN_NAMES[id] } as AgentCatalogRow));
  const ordered = [...own, ...listed(agents, Object.keys(settings.agentPermissions)).filter((agent) => !SAVED.has(agent.id))].sort((a, b) => rank(a.id) - rank(b.id));
  return (
    <>
      <SettingsGroup title={t("Permissions")} section="agent-permissions">
        {ordered.filter((agent) => rank(agent.id) < 2).map(({ id, name }) => <AgentPermissionRow key={id} agent={id} name={name} mark={<AgentMark agent={id} size={16} />} />)}
        {failed ? <CatalogFailed retry={retry} /> : agents === null && <p className="settings-item settings-hint" role="status">{t("Loading…")}</p>}
        {/* the one action for every agent, at the list's end: the riskiest choice is not the page's first control */}
        {!watching && <SkipAllRow onAsk={() => setConfirming(true)} />}
      </SettingsGroup>
      {confirming && <ConfirmDialog title={t("Skip confirmations for every agent")} body={t("Every agent started from Ovis will run commands without asking. Each row's reset puts it back.")}
        confirmLabel={t("Apply")} onConfirm={async () => { skipAll(); setConfirming(false); }} onClose={() => setConfirming(false)} />}
    </>
  );
}

function SkipAllRow({ onAsk }: { onAsk: () => void }) {
  const t = useT();
  const words = useContext(SettingsQuery);
  const label = t("Skip confirmations for every agent");
  if (words.length > 0 && !matchesSettingsQuery(words, label, t("approve allow ask before running auto yolo dangerous commands"))) return null;
  return (
    <button type="button" className={ROW_BUTTON} data-section="skip-all" onClick={onAsk}>
      <ShieldOff className="settings-opens-icon" aria-hidden="true" />
      <span className="settings-row-text"><span className="settings-label">{label}…</span></span>
    </button>
  );
}

/** Ovis's own settings first, then the agents with a flag; one whose launch takes none is not listed */
function rank(id: string): number {
  return SAVED.has(id) ? 0 : Object.hasOwn(AGENT_PERMISSIONS, id) ? 1 : 2;
}

/**
 * The agents a topic page lists: the ones New workspace, New tab and New worktree can start (a setting for any other
 * would do nothing), from the catalog, and those with a saved value even while the catalog cannot be read, so a value
 * that still applies to every launch can always be seen and reset.
 */
function listed(agents: readonly AgentCatalogRow[] | null, saved: readonly string[]): AgentCatalogRow[] {
  const shown = (agents ?? []).filter((agent) => SUPPORTED_AGENT_KINDS.has(agent.id));
  const missing = saved.filter((id) => SUPPORTED_AGENT_KINDS.has(id) && !shown.some((agent) => agent.id === id));
  return [...shown, ...missing.map((id) => ({ id, name: agentDisplayName(id) }) as AgentCatalogRow)];
}

/** More settings → Agents, Models: the model and effort a new agent starts with, one row per agent whose launch takes them */
export function ModelsPage({ watching = false }: { watching?: boolean }) {
  const { settings } = useSettings();
  const t = useT();
  const { agents, failed, retry } = useCatalogAgents();
  // The two legacy settings are always available, including when the PC cannot list its agents.
  const names = new Map(listed(agents, Object.keys(settings.agentModels)).map(({ id, name }) => [id, name]));
  const rows = [...new Set(["claude", "codex", ...names.keys()])].filter((id) => launchCapabilities(id).model);
  return (
    <SettingsGroup title={t("Models")} section="agent-models">
      <LaunchDefaultsHeader />
      {rows.map((id) => <LaunchDefaultRow key={id} agent={id} name={names.get(id) ?? agentDisplayName(id)} watching={watching} />)}
      {failed && <CatalogFailed retry={retry} />}
    </SettingsGroup>
  );
}
