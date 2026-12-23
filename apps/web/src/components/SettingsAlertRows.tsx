import { useContext, useRef, useState, type ReactNode } from "react";
import { ApiError } from "@ovis/sdk/host";

import { pcAlertKey } from "../../../../packages/protocol/machines.ts";
import { updateAlertFilters, useAlertFilters } from "../lib/alertFilters.ts";
import { previewAlertSound, unlockAlertSound } from "../lib/alertSound.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { inNativeApp, onIos } from "../lib/nativeApp.ts";
import { notificationState } from "../lib/notifications.ts";
import { pushSupported, testDevicePush } from "../lib/push.ts";
import { repairFailed, runPushAction, usePushHealth, type PushActionOutcome, type PushActionResult } from "../lib/pushHealth.ts";
import { useSettings } from "../lib/settings.ts";
import { repairOutcome } from "../lib/useNotifications.ts";
import { repairFailureText } from "./PushHealthNotice.tsx";
import { Segmented, SettingsGroup, SettingsQuery, SettingsRow, Toggle } from "./SettingsControls.tsx";
import { SettingsAt, useSettingsFacts } from "./SettingsFacts.tsx";

/**
 * Alerts reach this device: it was asked, and said yes. The setting alone says only that an open Ovis tells what
 * happens, which needs nobody's yes.
 */
export function alertsHereOn(alertsOn: boolean): boolean {
  return alertsOn && notificationState() === "granted";
}

/** what a row's state says under it, and what tests read it by */
const Hint = ({ children }: { children: string | null }) => children === null ? null : <span className="settings-hint" role="status" data-testid="push-health-hint">{children}</span>;

/**
 * With alerts off nothing tells anything here, in an open Ovis either: the other choices wait for the switch, and
 * name it where it is not in sight.
 */
function useAlertsOff(): { off: boolean; why: ReactNode } {
  const { settings } = useSettings();
  const t = useT();
  const at = useContext(SettingsAt);
  const words = useContext(SettingsQuery);
  const off = !settings.alertsOn;
  return { off, why: off && (at !== "alerts" || words.length > 0) ? <span className="settings-hint">{t("“{name}” is off.", { name: t("Alerts on this device") })}</span> : undefined };
}

/** Why a device that was never asked, or said no, is not told: with the way to change it, where there is one. */
function unreachedText(t: Translate, asked: boolean): string {
  const state = notificationState();
  if (state === "denied") return inNativeApp() ? t("Allow notifications for Ovis in the phone's Settings, then try again.") : t("Allow notifications in your browser settings, then try again.");
  if (state === "default") return asked ? t("The question about alerts was closed without a yes. Turn this on again, then choose Allow.") : t("For now you are told only while Ovis is open.");
  // Safari's own tabs never get one; Ovis on the Home Screen does
  const { standalone = false } = navigator as Navigator & { standalone?: boolean };
  return onIos(navigator) && !standalone && window.isSecureContext
    ? t("On iPhone and iPad, alerts come only to Ovis on the Home Screen. Tap the Share button, then Add to Home Screen, and open it from there.")
    : t("Push alerts need HTTPS or localhost, and on iPhone the home-screen app.");
}

/** Whether this device gets alerts, with what stands in their way and the way to mend it. */
export function AlertsHereRow() {
  const { onEnableNotifications, onDisableNotifications } = useSettingsFacts();
  const { settings } = useSettings();
  const t = useT();
  const { health, busy, result } = usePushHealth();
  const wanted = useRef(settings.alertsOn);
  wanted.current = settings.alertsOn;
  const on = alertsHereOn(settings.alertsOn);
  const supported = pushSupported();
  const turnOn = (): void => void runPushAction("repair", async () => repairOutcome(await onEnableNotifications()), () => wanted.current);
  const hint = busy === "repair" ? t("Turning alerts on…")
    : !settings.alertsOn ? null
    : !on ? unreachedText(t, result === "permission")
    : !supported || result === "unsupported" ? t("Push alerts need HTTPS or localhost, and on iPhone the home-screen app.")
    : repairFailureText(t, result)
    ?? (result === "missing" || health.problem === "missing" ? t("This device's push subscription is missing. Turn alerts on again.")
    : result === "gone" || health.problem === "gone" ? t("The push service retired this device's subscription. Turn alerts on again to make a new one.")
    : health.problem === "key-mismatch" ? t("This device's push subscription was made for another server key. Turn alerts on again to make a new one.")
    : health.problem === "rejected" ? t("The push service refused the last alert to this device. Send a test to check whether it still does.")
    : health.transient !== null ? t("The last alert did not reach this device; the next one is tried as usual. Send a test to check.")
    : null);
  const mends = on && supported && (health.repair || repairFailed(result) || result === "missing" || result === "gone");
  const label = t("Alerts on this device");
  return (
    <SettingsRow label={label} description={t("When on, this device tells you when an agent needs you or finishes, even with Ovis closed. The first time, it asks whether Ovis may. Other devices keep their own choice.")} keywords={`${t("alerts push bell")} ${t("turn off mute do not disturb no alerts not ringing banner")}`}
      condition={hint !== null && <><Hint>{hint}</Hint>{mends && busy !== "repair" && <button type="button" className="btn btn-primary self-start mt-1 pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" onClick={(event) => {
        // the button is gone while alerts are turned on: the focus stays in the row, on its switch
        event.currentTarget.closest(".settings-row")?.querySelector<HTMLElement>("[role='switch']")?.focus();
        if (busy === null) turnOn();
      }}>{t("Turn alerts on again")}</button>}</>}>
      {/* not disabled while it works: a control that turns itself off drops the focus of the keyboard on it */}
      <Toggle label={label} checked={on} onChange={(next) => { if (busy === "repair") return; if (next) turnOn(); else void onDisableNotifications(); }} />
    </SettingsRow>
  );
}

/** one alert to this device now, to see that they arrive */
export function AlertTestRow() {
  const { settings } = useSettings();
  const t = useT();
  const { busy, result } = usePushHealth();
  const wanted = useRef(settings.alertsOn);
  wanted.current = settings.alertsOn;
  const { off, why } = useAlertsOff();
  const usable = alertsHereOn(settings.alertsOn) && pushSupported();
  // a test on a device that gets no alerts says so instead of doing nothing
  const [refused, setRefused] = useState(false);
  const send = (): void => void runPushAction("test", async (): Promise<PushActionOutcome> => {
    let endpoint: string | undefined;
    try {
      const sent = await testDevicePush((tested) => { endpoint = tested; });
      return { result: sent, endpoint: sent === "missing" ? null : endpoint };
    } catch (error) {
      // gone: the push service retired the endpoint; Turn alerts on again subscribes this device anew
      const code = error instanceof ApiError ? error.code : null;
      // a watching device may receive alerts but never send one: the line says so, and Send test stays unavailable
      const failure: PushActionResult = code === "subscription_not_found" ? "missing" : code === "subscription_gone" ? "gone" : code === "read_only" ? "read-only" : "failed";
      return { result: failure, endpoint };
    }
  }, () => wanted.current);
  const hint = !usable ? refused ? t("“{name}” is off.", { name: t("Alerts on this device") }) : null
    : result === "sent" ? t("Test notification sent. Check this device for the alert.")
    : result === "read-only" ? t("This device can only watch.")
    : result === "failed" ? t("Could not send the test notification. Try again.") : null;
  return (
    <SettingsRow label={t("Test notification")} description={t("Sends one alert to this device now, so you can check that push alerts arrive here. If it cannot be sent, the line under the name says so.")} condition={why ?? (hint !== null && <Hint>{hint}</Hint>)}>
      <button type="button" className="btn" disabled={off || (usable && result === "read-only")} aria-disabled={busy !== null || undefined} onClick={() => {
        setRefused(!usable);
        if (usable && busy === null) send();
      }}>{busy === "test" ? t("Sending…") : t("Send test")}</button>
    </SettingsRow>
  );
}

export function AlertInputRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const { off, why } = useAlertsOff();
  return (
    <SettingsRow label={t("An agent needs you")} condition={why} description={t("An agent asks you something, or asks before it runs a command or changes a file. An alert waits a moment first and is not sent if the pane changes meanwhile, as when you answer at the PC.")} keywords={`${t("Alert me when")} ${t("Needs input")} ${t("Needs permission")}`} reset={["alertInput"]}>
      <Toggle label={t("An agent needs you")} checked={settings.alertInput} disabled={off} onChange={(alertInput) => update({ alertInput })} />
    </SettingsRow>
  );
}

export function AlertDoneRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const { off, why } = useAlertsOff();
  return (
    <SettingsRow label={t("An agent finishes")} condition={why} description={t("A minute or more: only work that took that long. An agent's terminal that ends alerts too, but an open Ovis stays quiet about it after a short turn.")} keywords={`${t("Alert me when")} ${t("Finished")} ${t("Long turn finished")} ${t("Any turn finished")}`} wide reset={["alertDone"]}>
      <Segmented label={t("An agent finishes")} value={settings.alertDone} disabled={off} onChange={(alertDone) => update({ alertDone })} options={[{ value: "off", label: t("Off") }, { value: "long", label: t("A minute or more") }, { value: "always", label: t("Every turn") }]} />
    </SettingsRow>
  );
}

export function AlertSoundRow() {
  const { settings, update } = useSettings();
  const t = useT();
  // the Sound switch as last set: the preview waits for the audio, and must not play once it is off
  const wanted = useRef(settings.alertSound);
  const { off, why } = useAlertsOff();
  return (
    <SettingsRow label={t("Play sounds")} condition={why} description={t("On this device, an open tab of the app chimes for the alerts chosen above. Turning this on plays the chime once.")} keywords={t("chime ringtone mute no sound")} reset={["alertSound"]}>
      <Toggle label={t("Play sounds")} checked={settings.alertSound} disabled={off} onChange={(alertSound) => {
        update({ alertSound });
        wanted.current = alertSound;
        // this tap is the gesture the page needs to play audio
        if (alertSound) void unlockAlertSound().then((ready) => { if (ready && wanted.current) previewAlertSound(); });
      }} />
    </SettingsRow>
  );
}

/** the finer events, kept apart from the settings (lib/alertFilters.ts) */
export type AlertKind = "permission" | "error" | "workers";

export function alertKindWords(kind: AlertKind, t: Translate): readonly [name: string, help: string] {
  switch (kind) {
    case "permission": return [t("Needs permission"), t("An agent asks before it runs a command or changes a file. One that does not say so alerts as “An agent needs you”.")];
    case "error": return [t("Stopped on an error"), t("A turn that ended on an error, as Claude Code, Codex, OmO and Letta report it")];
    case "workers": return [t("Task for another agent finished"), t("An agent finished a task another agent gave it. When off, you hear once the agent that gave it finishes.")];
  }
}

export function AlertKindRow({ kind }: { kind: AlertKind }) {
  const { settings } = useSettings();
  const t = useT();
  const filters = useAlertFilters();
  const { off, why } = useAlertsOff();
  const [label, help] = alertKindWords(kind, t);
  // a finish like any other: with those off it is off too
  const noFinish = kind === "workers" && settings.alertDone === "off";
  const on = kind === "permission" ? filters.permission ?? settings.alertInput
    : kind === "error" ? filters.error !== false : filters.workers === true && !noFinish;
  const changed = kind === "permission" ? filters.permission !== undefined && filters.permission !== settings.alertInput : kind === "error" ? filters.error === false : filters.workers === true;
  return (
    <SettingsRow label={label} description={help} keywords={t("Alert me when")} condition={why ?? (noFinish && <span className="settings-hint">{t("“{name}” is off.", { name: t("An agent finishes") })}</span>)} resetAlso={{ changed, restore: () => updateAlertFilters({ [kind]: undefined }) }}>
      <Toggle label={label} checked={on} disabled={off || noFinish} onChange={(next) => updateAlertFilters({ [kind]: next })} />
    </SettingsRow>
  );
}

/** which PCs this device hears from; one PC leaves nothing to choose */
export function AlertPcs() {
  const { machines } = useSettingsFacts();
  const t = useT();
  const { pcsOff } = useAlertFilters();
  const { off, why } = useAlertsOff();
  if (machines.length < 2) return null;
  const listed = [...machines].sort((a, b) => Number(b.kind === "local") - Number(a.kind === "local"));
  return (
    <SettingsGroup title={t("Alerts from")} section="alert-pcs">
      {listed.map((machine) => {
        const key = pcAlertKey(machine);
        return (
          <SettingsRow key={machine.id} label={machine.name} condition={why} description={t("When off, this device gets no alert from this PC, on any channel. The PC stays connected, and other devices still get its alerts.")}>
            <Toggle label={t("Alerts from {name}", { name: machine.name })} checked={!pcsOff.includes(key) && !pcsOff.includes(machine.name)} disabled={off}
              onChange={(on) => updateAlertFilters({ pcsOff: on ? pcsOff.filter((item) => item !== key && item !== machine.name) : [...pcsOff, key] })} />
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}
