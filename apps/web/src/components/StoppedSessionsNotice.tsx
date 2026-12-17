/**
 * The agents a restart of a PC stopped (lib/stoppedSessions.ts): one line in the pane column with Restore all, Choose…
 * to restore them one by one, and Not now. Nothing starts until the person presses one. A pane offering one also says
 * so over its terminal (StoppedPaneBanner), with its own Restore.
 */
import { useState } from "react";
import { X } from "lucide-react";

import "./LanExposureNotice.css";

import type { StoppedSession, StoppedSessionsOutcome } from "../../../../packages/protocol/stopped-sessions.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useStoppedSessionsApi, type StoppedSessionsApi } from "../lib/stoppedSessions.ts";

const folderName = (cwd: string): string => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;

/** What a restore left to say: the panes it could not start, by the first reason given; null when every one started. */
function leftOver(outcome: StoppedSessionsOutcome, t: Translate): string | null {
  const failed = outcome.results.filter((result) => result.outcome === "refused" || result.outcome === "unconfirmed");
  if (failed.length === 0) return null;
  const reason = failed[0]!.outcome === "unconfirmed" ? t("Its start did not answer. Check the pane before trying again.") : failed[0]!.error?.message ?? "";
  return t("Not restored: {count}. {reason}", { count: failed.length, reason });
}

const howItComesBack = (session: StoppedSession, t: Translate): string =>
  session.resumes ? t("Reopens its conversation") : t("Starts new: Ovis could not confirm its conversation");

export function StoppedSessionsNotice({ api, pcName }: { api: StoppedSessionsApi; pcName: (machineId: string) => string }) {
  const t = useT();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const count = api.pcs.reduce((sum, pc) => sum + pc.sessions.length, 0);
  if (count === 0 && said === null) return null;

  const run = async (acts: () => Promise<StoppedSessionsOutcome[]>) => {
    setBusy(true);
    try {
      const outcomes = await acts();
      setSaid(outcomes.map((outcome) => leftOver(outcome, t)).find((line) => line !== null) ?? null);
    } catch (error) {
      setSaid(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const all = (action: "restore" | "dismiss") => run(() => Promise.all(api.pcs.map((pc) => api.act(pc.machineId, action, pc.sessions.map((session) => session.pane_id)))));
  const several = api.pcs.length > 1;
  return (
    <div className="update-notice is-line is-warning" role="status" data-testid="stopped-sessions">
      <span>{count === 0 ? said : count === 1 ? t("1 agent session was stopped by the restart.") : t("{count} agent sessions were stopped by the restart.", { count })}</span>
      {count > 0 && (
        <div className="lan-exposure-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void all("restore")}>{busy ? t("Restoring…") : t("Restore all")}</button>
          <button type="button" className="btn btn-ghost" disabled={busy} aria-expanded={choosing} onClick={() => setChoosing((open) => !open)}>{t("Choose…|stopped sessions")}</button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void all("dismiss")}>{t("Not now")}</button>
        </div>
      )}
      {count === 0 && <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => setSaid(null)}><X /></button>}
      {count > 0 && said !== null && <p className="basis-full m-0 text-status-blocked" role="alert">{said}</p>}
      {count > 0 && choosing && (
        <ul className="basis-full m-0 p-0 list-none flex flex-col gap-[var(--space-1)]" aria-label={t("Stopped agent sessions")}>
          {api.pcs.flatMap((pc) => pc.sessions.map((session) => (
            <li key={`${pc.machineId}\u0000${session.pane_id}`} className="flex items-center gap-[var(--space-2)] min-w-0">
              <span className="flex-auto min-w-0 truncate" title={session.cwd}>
                {several ? `${pcName(pc.machineId)} · ` : ""}{t("{agent} in {folder}", { agent: agentDisplayName(session.agent), folder: folderName(session.cwd) })}
                <span className="text-text-dim"> · {howItComesBack(session, t)}</span>
              </span>
              <button type="button" className="btn flex-none" disabled={busy} onClick={() => void run(async () => [await api.act(pc.machineId, "restore", [session.pane_id])])}>{t("Restore")}</button>
            </li>
          )))}
        </ul>
      )}
    </div>
  );
}

/** Over a pane that offers an agent the restart stopped: what ran there, and Restore for it alone. */
export function StoppedPaneBanner({ paneId }: { paneId: string }) {
  const t = useT();
  const machineId = useMachineId();
  const api = useStoppedSessionsApi();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const session = api?.entry(machineId, paneId) ?? null;
  if (api === null || (session === null && said === null)) return null;
  const restore = async () => {
    setBusy(true);
    try { setSaid(leftOver(await api.act(machineId, "restore", [paneId]), t)); }
    catch (error) { setSaid(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return (
    <div className="terminal-banner" role="status" data-testid="stopped-pane">
      <span>{session === null ? said : `${t("{agent} ran here until the restart.", { agent: agentDisplayName(session.agent) })} · ${howItComesBack(session, t)}`}</span>
      {session !== null && <button type="button" className="btn terminal-banner-action" disabled={busy} onClick={() => void restore()}>{busy ? t("Restoring…") : t("Restore")}</button>}
      {session === null && <button type="button" className="btn terminal-banner-action" onClick={() => setSaid(null)}>{t("Dismiss")}</button>}
    </div>
  );
}
