import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import type { FoundHerdrSession, Machine } from "../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import { addLocalSession, findLocalSessions } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";

/** Why the server added no session (`local_session_<failure>`, MachineManager.addLocalSession), in words. */
function failureText(t: ReturnType<typeof useT>, error: unknown): string {
  switch ((error instanceof ApiError ? error.code : null) ?? "") {
    case "local_session_served": return t("This Ovis serves that herdr session already: it is this PC.");
    case "local_session_added": return t("That herdr session is added already.");
    case "local_session_gone": return t("That herdr session is not running. Start it with herdr, then add it.");
    case "local_session_refused": return t("That herdr session's socket is not one this account can use safely.");
    default: return t("That herdr session could not be added. Try again.");
  }
}

/**
 * The SSH tab's other herdr sessions of this PC (`herdr --session <name>`), one press each: the server serves the one it
 * adds through a child server of its own, with no SSH (MachineManager.addLocalSession). The session this Ovis serves is
 * not listed. A window the server will not tell (owner_only) shows nothing.
 */
export function LocalSessionPicks({ onConnectMachine }: { onConnectMachine: (machine: Machine) => void }) {
  const t = useT();
  const [sessions, setSessions] = useState<(FoundHerdrSession & { added?: string })[] | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    findLocalSessions().then(({ sessions: found }) => { if (live) setSessions(found); }, () => { if (live) setSessions([]); });
    return () => { live = false; };
  }, []);
  if (!sessions?.length) return null;
  const add = (socket: string) => {
    if (adding !== null) return;
    setAdding(socket);
    setFailure(null);
    void addLocalSession(socket).then(({ machine }) => onConnectMachine(machine), (error: unknown) => { setFailure(failureText(t, error)); })
      .finally(() => setAdding(null));
  };
  return (
    <section className="connect-picks flex flex-col gap-2" aria-label={t("herdr sessions on this PC")} data-testid="local-sessions">
      <p className="settings-label">{t("herdr sessions on this PC")}</p>
      <div className="connect-picks-list flex flex-wrap gap-2">
        {sessions.map((found) => found.added
          ? <span key={found.socket_path} className="connect-found-added inline-flex flex-none items-center gap-1 text-status-done text-sm [&_svg]:w-[14px] [&_svg]:h-[14px]"><Check aria-hidden="true" />{found.label} · {t("Added")}</span>
          : <button key={found.socket_path} type="button" className="btn" disabled={adding !== null} title={found.socket_path} onClick={() => add(found.socket_path)}>{found.label}</button>)}
      </div>
      {failure !== null && <p className="settings-hint" role="alert">{failure}</p>}
    </section>
  );
}
