import { useEffect, useState } from "react";
import { GitPullRequest, Monitor } from "lucide-react";

import type { GitHubCliAccount, GitHubCliStatus } from "../../../../packages/protocol/pull-request.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { host } from "../lib/host.ts";
import { useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsBare, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

const GH_INSTALL_URL = "https://cli.github.com";

export interface GitHubPageProps {
  machines?: readonly Pick<Machine, "id" | "name" | "state">[];
  /** a device that can only watch is shown no accounts and starts no sign-in */
  watching?: boolean;
  /** shows the sign-in tab once the PC opened it */
  onOpenPane?: (machineId: string, paneId: string) => void;
}

export function GitHubPage({ machines = [], watching = false, onOpenPane }: GitHubPageProps) {
  const { settings, update } = useSettings();
  const t = useT();
  const connected = machines.filter((machine) => machine.state === "connected");
  return (
    <SettingsBare.Provider value={true}>
      <SettingsGroup section="github">
        <SettingsRow label={t("Show pull requests")} icon={GitPullRequest} reset={["showPullRequests"]} keywords={t("pull requests PR badge gh")}
          description={t("On every device, shows the pull requests the GitHub CLI (gh) on each PC finds: a badge on each workspace in the sidebar, the Pull requests button in the header and the Pull request tab in Files. When off, Ovis stops asking gh for them.")}>
          <Toggle label={t("Show pull requests")} checked={settings.showPullRequests} onChange={(showPullRequests) => update({ showPullRequests })} />
        </SettingsRow>
      </SettingsGroup>
      {/* which accounts a PC signs in with is shown to a device that may drive it (apps/host/services/access/permission-manager.ts) */}
      {!watching && connected.length > 0 && (
        <SettingsGroup title={t("GitHub CLI sign-in")} section="github-accounts" heading>
          {connected.map((machine) => <GitHubPcRow key={machine.id} machine={machine} watching={watching} onOpenPane={onOpenPane} />)}
        </SettingsGroup>
      )}
    </SettingsBare.Provider>
  );
}

type Read = { kind: "loading" } | { kind: "failed" } | { kind: "read"; status: GitHubCliStatus };

/** the accounts gh uses: the active one of each host, or every one an older gh lists without saying */
export function shownAccounts(accounts: readonly GitHubCliAccount[]): GitHubCliAccount[] {
  const active = accounts.filter((account) => account.active);
  return active.length > 0 ? active : [...accounts];
}

function GitHubPcRow({ machine, watching, onOpenPane }: { machine: Pick<Machine, "id" | "name">; watching: boolean; onOpenPane: ((machineId: string, paneId: string) => void) | undefined }) {
  const t = useT();
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setRead({ kind: "loading" });
    host.files.fetchGitHubStatus(machine.id, controller.signal).then(
      (status) => { if (!controller.signal.aborted) setRead({ kind: "read", status }); },
      () => { if (!controller.signal.aborted) setRead({ kind: "failed" }); },
    );
    return () => controller.abort();
  }, [machine.id]);

  const signIn = (): void => {
    setStarting(true);
    setStartFailed(false);
    host.files.startGitHubSignIn({}, machine.id).then(
      (started) => onOpenPane?.(machine.id, started.pane_id),
      () => setStartFailed(true),
    ).finally(() => setStarting(false));
  };

  const status = read.kind === "read" ? read.status : null;
  const accounts = status?.gh === "found" ? shownAccounts(status.accounts) : [];
  const state = read.kind === "loading" ? t("Checking…")
    : read.kind === "failed" ? t("Couldn't read gh on this PC.")
    : status?.gh === "missing" ? t("GitHub CLI (gh) is not installed.")
    : accounts.length === 0 ? t("Not signed in to GitHub.")
    : accounts.map((account) => account.host === "github.com" ? `@${account.login}` : `@${account.login} (${account.host})`).join(", ");
  const canSignIn = !watching && onOpenPane !== undefined && status?.gh === "found";
  return (
    <SettingsRow label={machine.name} icon={Monitor} keywords={t("gh auth login sign in account")}
      description={t("Sign in opens a terminal tab on this PC that runs gh auth login. Follow its steps there: it shows a code to enter at github.com/login/device.")}
      condition={<span className="settings-condition" role="status">{startFailed ? t("Couldn't open the sign-in tab.") : state}</span>}>
      {status?.gh === "missing"
        ? <a className="btn" href={GH_INSTALL_URL} target="_blank" rel="noreferrer">{t("Install gh")}</a>
        : canSignIn && <button type="button" className="btn" disabled={starting} aria-busy={starting} onClick={signIn}>{accounts.length === 0 ? t("Sign in") : t("Sign in again")}</button>}
    </SettingsRow>
  );
}
