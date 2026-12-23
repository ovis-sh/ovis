import { useEffect, useRef, useState } from "react";

import type { HealthAuth } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { demoBuild } from "../lib/demo.ts";
import { canHideMachine, isMachineShown, setHiddenMachines, useHiddenMachines, withMachineHidden } from "../lib/hiddenMachines.ts";
import { apiFetch } from "../lib/host.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useInstallPrompt } from "../lib/install.ts";
import { changePc, inNativeApp } from "../lib/nativeApp.ts";
import { loadSavedPcs } from "../lib/relay/savedPcs.ts";
import { useSettings } from "../lib/settings.ts";
import { serverIdOfPath, shellMode } from "../lib/shellMode.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { failureText, inRelayShell, useRelay, type RelayState } from "../lib/useRelay.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { relayOffered } from "./ConnectPhoneDialog.tsx";
import { DevicesPanel } from "./DevicesPanel.tsx";
import { DeviceTimingRow } from "./DeviceTimingRow.tsx";
import { PcLoadSetting } from "./MachineStats.tsx";
import { usePagePcs } from "./PagePcs.tsx";
import { RelayDirectRow, statusText } from "./RelayPanel.tsx";
import { RelayUsageGroup } from "./RelayUsage.tsx";
import { SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";
import { SignOutRow } from "./SignOutRow.tsx";

/** What the app's Change PC row says of this page: the demo only where the demo build marked it (lib/demo.ts) */
export function changePcDescription(t: Translate, demo: boolean, host: string): string {
  return demo ? t("This is the demo. Go back to the app's list of PCs to open yours.") : t("This app shows {address}. Go back to its list of PCs to open another.", { address: host });
}

/** More settings → PCs & devices: what of this PC, its devices and its relay is set once or never. */
export function DevicesMore({ auth, security, onSignOut, onRevokedAll, machines }: { auth: HealthAuth | null; security: SecurityFacts; onSignOut: (() => Promise<void>) | null; onRevokedAll: () => void; machines: readonly Machine[] }) {
  const { settings, update } = useSettings();
  const t = useT();
  const installPrompt = useInstallPrompt();
  const nativeApp = inNativeApp();
  const relayPc = shellMode() === "relay" ? serverIdOfPath(window.location.pathname) : null;
  const [confirmForget, setConfirmForget] = useState(false);
  const wakeLockProblem = !window.isSecureContext ? t("Needs HTTPS or localhost.") : !("wakeLock" in navigator) ? t("This browser can't keep the screen on.") : null;
  const relay = useRelay();
  const relayReadOnly = auth?.role === "watch";
  const closesGate = security.state === "known" && security.summary.pairing_gate === "open" && !security.summary.token_configured;
  const { refreshOwnId } = usePagePcs();
  return (
    <>
      <SidebarPcsGroup machines={machines} />
      <SettingsGroup section="remote-more"><PcLoadSetting machines={machines} /></SettingsGroup>
      {(nativeApp || relayPc !== null) && (
        <SettingsGroup title={t("This app")} section="this-app">
          {nativeApp && (
            <SettingsRow label={t("Change PC")} description={changePcDescription(t, demoBuild(), window.location.host)}>
              <button type="button" className="btn" onClick={() => void changePc()}>{t("Change PC")}</button>
            </SettingsRow>
          )}
          {relayPc !== null && (
            <>
              <SettingsRow label={t("Forget this PC")} description={t("Deletes this phone's key for this PC. Pairing again takes a new QR code from the PC.")}>
                <button type="button" className="btn" onClick={() => setConfirmForget(true)}>{t("Forget this PC")}</button>
              </SettingsRow>
              {confirmForget && (
                <ConfirmDialog title={t("Forget this PC?")}
                  body={t("This phone's key for it is deleted here, and the PC keeps listing this phone until it is revoked there. Pairing again takes a new QR code from the PC.")}
                  confirmLabel={t("Forget")} onClose={() => setConfirmForget(false)}
                  onConfirm={async () => { await (await loadSavedPcs()).forgetSavedPc(relayPc); window.location.assign("/"); }} />
              )}
            </>
          )}
        </SettingsGroup>
      )}

      <SettingsGroup title={t("Devices and access")} section="devices-more" className="[&:not(:has(.settings-row,.settings-hint,.settings-description,button))]:hidden">
        {/* in the hosted shell too (a phone reaching this PC through the relay or directly), there without the switch */}
        {(relayOffered(relay) || inRelayShell()) && <RelayDirectRow relay={relay} readOnly={relayReadOnly || inRelayShell()} />}
        {/* strict mode: one row with its switch; what it ends is said when it is turned on */}
        <DevicesPanel part="access" auth={auth} onRevokedAll={onRevokedAll} />
        {onSignOut && <SignOutRow onSignOut={onSignOut} label={t("Sign out of this PC")} />}
        <RemoteActionLogRow />
      </SettingsGroup>
      <SettingsGroup title={t("This device")} section="phone-more">
        <SettingsRow label={t("Keep screen on")} description={t("Keeps this device's screen from turning off while a terminal or chat pane is open and the app is in front.")} keywords={t("sleep awake dim screen off")} reset={["keepScreenOn"]}
          condition={wakeLockProblem !== null && <span className="settings-condition">{wakeLockProblem}</span>}>
          <Toggle label={t("Keep screen on")} checked={settings.keepScreenOn} onChange={(keepScreenOn) => update({ keepScreenOn })} />
        </SettingsRow>
        {/* only where this browser can install the app now */}
        {!installPrompt.installed && installPrompt.canInstall && <SettingsRow label={t("Install")}>
          <button type="button" className="btn btn-primary" onClick={() => void installPrompt.install()}>{t("Install app")}</button>
        </SettingsRow>}
        <DeviceTimingRow />
      </SettingsGroup>
      {relayOffered(relay) && !relayReadOnly && <RelayControls relay={relay} closesGate={closesGate} onReset={() => refreshOwnId(true)} />}
      <RelayUsageGroup machines={machines} />
    </>
  );
}

/**
 * The remote action log (docs/remote-audit.md) is always on: this row says so, and where its file is, which the PC tells
 * its own window alone (GET /api/audit). Another device is told to read it on the PC.
 */
export function RemoteActionLogRow() {
  const t = useT();
  // undefined while asked; null where this PC tells only its own window
  const [log, setLog] = useState<{ path: string; failure: string | null } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    apiFetch("/api/audit").then(async (response) => {
      const body = response.ok ? await response.json() as { path?: unknown; last_error?: { code?: unknown } | null } : null;
      const failure = typeof body?.last_error?.code === "string" ? body.last_error.code : null;
      if (live) setLog(typeof body?.path === "string" ? { path: body.path, failure } : null);
    }).catch(() => { if (live) setLog(null); });
    return () => { live = false; };
  }, []);
  return (
    <SettingsRow label={t("Remote action log")} keywords={t("audit security log history")}
      description={t("What other devices, PCs and MCP or SDK clients do on this PC is written to a file on it that only you can read, and is never sent anywhere. Typed text, messages and file contents are left out, and so is what you do at this PC's own screen.")}
      condition={log === undefined ? undefined : <span className="settings-condition" role="status">
        {log === null ? t("Run ovis audit on that PC to see it.") : <code className="[overflow-wrap:anywhere]">{log.path}</code>}
        {log?.failure != null && <>{" "}{t("Its last write failed ({code}), so actions are not being logged.", { code: log.failure })}</>}
      </span>}>
      <span className="text-text-dim">{log?.failure != null ? t("Not writing") : t("Always on")}</span>
    </SettingsRow>
  );
}

function RelayControls({ relay, closesGate, onReset }: { relay: RelayState; closesGate: boolean; onReset: () => void }) {
  const t = useT();
  // the English name stays the one the scripts know
  const switchLabel = t("Ovis relay|relay switch");
  const { status, pending, request } = relay;
  const [error, setError] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const resetButton = useRef<HTMLButtonElement>(null);
  if (status === null) return null;
  const on = status.blocked === null && status.phase !== "off";
  const run = async (action: "start" | "stop") => {
    setError(null);
    try { await request(action); } catch (reason) { setError(failureText(reason)); }
  };
  return (
    <SettingsGroup title={t("Ovis relay")} section="relay">
      <SettingsRow label={switchLabel} keywords={`${t("Ovis relay")} ${t("remote access from outside proxy tunnel")}`}
        condition={<span className={status.blocked !== null || status.phase === "error" ? "settings-condition" : "settings-hint"} role="status">{statusText(t, status)}</span>}>
        {status.blocked === null && <Toggle label={switchLabel} checked={on} onChange={(next) => { if (!pending) void run(next ? "start" : "stop"); }} />}
      </SettingsRow>
      {closesGate && !on && status.blocked === null && <p className="settings-item settings-condition">{t("Turning on the relay closes the device gate: a new browser then needs a pairing code or the access token.")}</p>}
      {error !== null && <p className="settings-item settings-hint relay-error" role="alert">{error}</p>}
      {/* a serve-only install refuses the reset too; an unreadable identity is what the reset mends */}
      {status.blocked !== "serve_only" && (
        <SettingsRow label={t("Reset relay identity")} description={t("Gives this PC a new identity on the relay. Phones paired through the relay will then need to scan a new code.")}>
          <button ref={resetButton} type="button" className="btn" title={t("Reset relay identity")} disabled={pending} onClick={() => setConfirmingReset(true)}>{t("Reset")}</button>
        </SettingsRow>
      )}
      {confirmingReset && (
        <ConfirmDialog title={t("Reset the relay identity?")} body={t("Phones paired through the relay will need to scan a new code.")}
          confirmLabel={t("Reset")} onClose={() => setConfirmingReset(false)} onConfirm={async () => {
            await request("reset-identity");
            setConfirmingReset(false);
            onReset();
            window.requestAnimationFrame(() => resetButton.current?.focus());
          }} />
      )}
    </SettingsGroup>
  );
}

function SidebarPcsGroup({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const hidden = useHiddenMachines();
  if (machines.length < 2) return null;
  const listed = [...machines].sort((a, b) => Number(b.kind === "local") - Number(a.kind === "local"));
  return (
    <SettingsGroup title={t("Show in sidebar")} section="sidebar-pcs">
      {listed.map((machine) => {
        const shown = isMachineShown(machines, hidden, machine.id);
        return (
          <SettingsRow key={machine.id} label={machine.name} description={t("Only on this device. A hidden PC stays connected, and a link or an alert still opens its panes. One PC is always shown.")}>
            <Toggle label={t("Show {name} in sidebar", { name: machine.name })} checked={shown} disabled={shown && !canHideMachine(machines, hidden, machine.id)} onChange={(show) => setHiddenMachines(withMachineHidden(machines, hidden, machine.id, !show))} />
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}
