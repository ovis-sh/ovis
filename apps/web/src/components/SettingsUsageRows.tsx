import type { ReactNode } from "react";

import { useT } from "../lib/i18n.ts";
import { useNow } from "../lib/liveClock.ts";
import { useSettings } from "../lib/settings.ts";
import { ALL_USAGE_MACHINES, canonicalUsageSourceValue, eligibleUsageRemotes, isHubAccount, PROVIDER_MARK, recordedNote, resolveUsageSource, usageSourceNote, useStatuslineSwitch, useUsage, useUsagePc, visibleUsageAccounts } from "../lib/usage.ts";
import { PROVIDER_NAME } from "../lib/usage-provider-names.ts";
import { AgentMark } from "./AgentMark.tsx";
import { Segmented, SettingsRow, SettingsSelect, Toggle, useSettingsFound } from "./SettingsControls.tsx";
import { useSettingsFacts } from "./SettingsFacts.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { framePanelClasses, UiFrame } from "./ui/Frame.tsx";
import { AccountLabel, UsageProblemNote, UsageWindowRows } from "./UsageMeters.tsx";

/** showUsage and usageCount, one choice: off, or what the meters count */
export function PlanLimitsRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Plan limits")} description={t("Meters of your plans' limits, on every device: Used shows the share already spent, Remaining what is left, and Off hides them.")}
      keywords={`${t("Show plan limits")} ${t("Meters show")} ${t("plan limits quota meters")} ${t("usage tokens left credits rate limit reset date")}`} wide reset={settings.showUsage ? ["showUsage", "usageCount"] : ["showUsage"]}>
      <Segmented label={t("Plan limits")} value={settings.showUsage ? settings.usageCount : "off"} onChange={(shown) => update(shown === "off" ? { showUsage: false } : { showUsage: true, usageCount: shown })} options={[{ value: "off", label: t("Off") }, { value: "used", label: t("Used") }, { value: "left", label: t("Remaining") }] as const} />
    </SettingsRow>
  );
}

/** nothing to choose while Ovis reads its own PC only */
export function UsageSourceRow() {
  const { settings, update } = useSettings();
  const { machines, watching } = useSettingsFacts();
  const t = useT();
  const pc = useUsagePc();
  const remoteMachines = eligibleUsageRemotes(machines, pc);
  const resolved = resolveUsageSource(settings.usageSource, pc, machines);
  const selected = resolved.mode === "all" ? ALL_USAGE_MACHINES : resolved.mode === "local" ? "" : resolved.canonicalId;
  const named = selected !== "" && selected !== ALL_USAGE_MACHINES;
  if (remoteMachines.length === 0 && !named) return null;
  const gone = named && !remoteMachines.some((machine) => canonicalUsageSourceValue(machine) === selected);
  return (
    <SettingsRow label={t("Read usage from")} description={t("Combine connected PCs into one unified view, or pick a single PC. Falls back to this PC while offline.")} htmlFor="settings-usage-source" wide reset={["usageSource"]}>
      <SettingsSelect id="settings-usage-source" value={selected} disabled={watching} onChange={(event) => update({ usageSource: event.target.value })}>
        {remoteMachines.length > 0 && <option value={ALL_USAGE_MACHINES}>{t("All PCs")}</option>}
        <option value="">{t("This PC")}</option>
        {remoteMachines.map((machine) => {
          const value = canonicalUsageSourceValue(machine);
          return <option key={value} value={value}>{machine.state === "connected" ? machine.name : `${machine.name} · ${t("Offline")}`}</option>;
        })}
        {gone && <option value={selected}>{`${selected} · ${t("Offline")}`}</option>}
      </SettingsSelect>
    </SettingsRow>
  );
}

/** offered where Claude's own limits fail (the popover's Read from Claude's status line instead); here only to turn it off */
export function StatusLineRow() {
  const { settings } = useSettings();
  const { watching } = useSettingsFacts();
  const t = useT();
  const statusline = useStatuslineSwitch(settings.showUsage);
  return <>
    {statusline.state?.supported && statusline.state.installed && <SettingsRow label={t("Read Claude's limits from its status line")}
      description={t("For networks that block Claude's usage service. It wraps Claude Code's status line on this PC to read the limits Claude shows there; your own status line keeps drawing as before, and turning this off puts Claude's settings back.")}>
      <Toggle label={t("Read Claude's limits from its status line")} checked={statusline.state.installed} disabled={watching} onChange={(enabled) => { if (!statusline.busy) void statusline.set(enabled); }} />
    </SettingsRow>}
    {statusline.error && <p className="settings-item settings-hint account-error text-status-blocked" role="alert">{statusline.error}</p>}
  </>;
}

/**
 * Each plan account Ovis reads, with its plan, how much of its limit is used, when it resets and the PC that read it
 * (the device keeps every PC's latest reading of an account, #4997).
 */
export function UsageAccounts(): ReactNode {
  const t = useT();
  const { settings } = useSettings();
  const usage = useUsage(settings.showUsage, settings.usageSource);
  const found = useSettingsFound();
  const remoteSource = usage.sourceStatus?.kind === "remote";
  const sourceNote = usage.sourceStatus ? usageSourceNote(usage.sourceStatus) : null;
  const now = useNow(30_000, settings.showUsage);
  if (!settings.showUsage) return null;
  const { groups, accounts: providers } = usage.report
    ? visibleUsageAccounts(usage.report.providers, remoteSource ? [] : settings.usageOrder, remoteSource ? [] : settings.usageHidden, settings.usageSort, settings.usageGlance, now)
    : { groups: [], accounts: [] };
  return (
    <section className="settings-section" data-section="usage-accounts" data-found={found ? "" : undefined} tabIndex={-1}>
      {sourceNote && (
        <p
          className={cn(
            "settings-description settings-note usage-source-note m-0 px-[var(--settings-inset)]",
            usage.sourceStatus?.kind === "fallback" && "text-notice",
          )}
          role="status"
        >
          {sourceNote}
        </p>
      )}
      {providers.length === 0 ? (
        <div className="settings-card">
          <p className="settings-item settings-hint" role="status">{usage.loading ? t("Loading…") : t("No accounts yet.")}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* each account grouped by provider and ordered by settings.usageSort, with a consistent header for single and multi-account providers */}
          {groups.map((group) => (
            <UiFrame key={group.id} className="gap-[var(--space-1-5)]">
              <div className="usage-group-head flex flex-row items-center gap-2 px-3 pt-2 pb-1 text-text-strong text-meta font-semibold tracking-[var(--tracking-tight)]">
                <AgentMark agent={PROVIDER_MARK[group.id]} size={16} />
                <span>{PROVIDER_NAME[group.id]}</span>
              </div>
              {group.accounts.map((entry) => {
                const originLabel = usage.sourceStatus?.kind === "remote" ? usage.sourceStatus.name : t("this PC");
                const readOnLabel = entry.originPc !== undefined
                  ? (isHubAccount(entry) ? `${entry.originPc} · ${t("Hub")}` : entry.originPc)
                  : entry.readOn !== undefined
                    ? entry.readOn.pc
                    : entry.mergedSources === "local+hub"
                      ? `${originLabel} · ${t("Hub")}`
                      : isHubAccount(entry) ? t("Hub")
                        : usage.sourceStatus?.kind === "remote" ? usage.sourceStatus.name : null;
                const recorded = recordedNote(entry, now);
                const hasHeader = entry.account !== null || entry.plan !== null || readOnLabel !== null;
                return (
                  <section
                    key={entry.key}
                    className={framePanelClasses(
                      cn(
                        "usage-provider usage-settings-account flex flex-col gap-[var(--space-2)] m-0 px-4 py-3",
                        entry.recorded?.stale && "is-stale",
                      ),
                    )}
                    aria-label={entry.account === null ? PROVIDER_NAME[entry.id] : `${PROVIDER_NAME[entry.id]} · ${entry.account}`}
                  >
                    {hasHeader && (
                      <header className="usage-provider-head flex items-center gap-2 min-w-0">
                        {entry.account !== null && (
                          <AccountLabel value={entry.account} className="flex-1 text-text-strong text-sm font-medium" />
                        )}
                        {entry.plan && <span className={badgeClasses("usage-plan capitalize [&.usage-plan]:text-text", { tone: "neutral", size: "compact", radius: "sm" })}>{entry.plan}</span>}
                        {readOnLabel && <span className={badgeClasses("usage-read-on ml-auto max-w-[40%] overflow-hidden text-ellipsis", { tone: "neutral", size: "compact", radius: "sm" })} title={entry.readOn?.pc ?? readOnLabel}>{readOnLabel}</span>}
                      </header>
                    )}
                    {recorded && <p className="usage-note usage-recorded m-0 text-text-dim text-xs [&>span]:block">{recorded.map((line) => <span key={line}>{line}</span>)}</p>}
                    <UsageProblemNote usage={entry} />
                    {entry.windows.length === 0 && !entry.credits && !entry.resets ? <p className="usage-note m-0 text-text-dim text-sm">{t("No limits read")}</p> : <UsageWindowRows usage={entry} now={now} count={settings.usageCount} />}
                  </section>
                );
              })}
            </UiFrame>
          ))}
        </div>
      )}
    </section>
  );
}
